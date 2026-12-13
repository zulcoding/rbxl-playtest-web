-- scheduler.luau — T02 scheduler + signal murni Luau (ADR-0003).
--
-- Seluruh logika antrean/resume ada di Luau; JS hanya memanggil
-- dispatch("step", dt) tiap frame dan dispatch("fireRaw", nama, ...)
-- untuk event mentah. Tidak ada coroutine yield yang menyeberang
-- batas WASM-JS: coroutine hanya di-resume dari dalam Luau.
--
-- Chunk ini di-capture JS sebagai satu dispatch function dan
-- memasang global: task, Signal, FakeInstance (pola WaitForChild
-- minimal T02, Instance penuh = T07), Scheduler { onRaw, now }.
-- Error callback dikirim ke host __outputError (didaftarkan saat
-- engine dibuat; env luau-web readonly sesudah create).
--
-- Urutan resume deterministik:
--   step(dt): now += dt, lalu (1) raw event antre FIFO,
--   (2) antrean defer snapshot FIFO (defer baru -> step berikut),
--   (3) timer jatuh tempo snapshot, urut wake naik lalu seq FIFO
--   (timer baru -> step berikut, termasuk wait(0)/delay(0)).
-- task.spawn: resume seketika sampai yield pertama (semantik Roblox).
-- Signal:Fire: koneksi snapshot urut Connect (yang sudah Disconnect
-- dilewati; Connect saat Fire tidak ikut Fire ini), lalu waiter
-- Signal:Wait FIFO. Tiap callback jalan di thread sendiri (spawn),
-- error satu callback tidak menghentikan yang lain.

local EPS = 1e-9

local now = 0
local seq = 0
local timers = {} -- { wake, seq, co, args? , waitStart? }
local deferred = {} -- { seq, co, args }
local rawQueue = {} -- { name, args }
local rawSignals = {} -- name -> SignalClass
local childWaiters = {} -- { parent, name, co, deadline? }

local function nextSeq()
	seq += 1
	return seq
end

local function reportError(err)
	__outputError(tostring(err))
end

local resumeThread -- forward declaration (rekursi lewat SignalClass/Fire)

local function scheduleTimer(wake, co, args, waitStart)
	table.insert(timers, {
		wake = wake,
		seq = nextSeq(),
		co = co,
		args = args,
		waitStart = waitStart,
	})
end

-- Resume satu thread; yield yang dikenal scheduler didaftarkan:
--   { __waitUntil, __waitStart } -> timer task.wait
--   { __onSuspend = fn }         -> fn(co) mendaftarkan waiter
-- Yield lain (coroutine.yield manual di thread spawn) tidak
-- didukung: thread dibiarkan suspended dan dicatat ke Output.
resumeThread = function(co, ...)
	local results = table.pack(coroutine.resume(co, ...))
	if not results[1] then
		reportError(results[2])
		return false
	end
	if coroutine.status(co) == "suspended" then
		local yielded = results[2]
		if type(yielded) == "table" and yielded.__waitUntil ~= nil then
			scheduleTimer(yielded.__waitUntil, co, nil, yielded.__waitStart)
		elseif type(yielded) == "table" and yielded.__onSuspend ~= nil then
			yielded.__onSuspend(co)
		else
			warn("scheduler: unsupported yield in spawned thread; thread left suspended")
		end
	end
	return true
end

local function spawnThread(fn, ...)
	local co = coroutine.create(fn)
	resumeThread(co, ...)
	return co
end

local function asThread(fnOrThread)
	if type(fnOrThread) == "thread" then
		return fnOrThread
	end
	return coroutine.create(fnOrThread)
end

-- task ----------------------------------------------------------------

local taskLib = {}

function taskLib.spawn(fnOrThread, ...)
	local co = asThread(fnOrThread)
	resumeThread(co, ...)
	return co
end

function taskLib.defer(fnOrThread, ...)
	local co = asThread(fnOrThread)
	table.insert(deferred, { seq = nextSeq(), co = co, args = table.pack(...) })
	return co
end

function taskLib.delay(seconds, fnOrThread, ...)
	local co = asThread(fnOrThread)
	scheduleTimer(now + math.max(seconds, 0), co, table.pack(...), nil)
	return co
end

function taskLib.wait(seconds)
	local duration = math.max(seconds or 0, 0)
	return coroutine.yield({ __waitUntil = now + duration, __waitStart = now })
end

-- SignalClass --------------------------------------------------------------

local SignalClass = {}
SignalClass.__index = SignalClass

function SignalClass.new()
	return setmetatable({ _connections = {}, _waiters = {} }, SignalClass)
end

function SignalClass:Connect(fn)
	local connection = { Connected = true, _fn = fn, _signal = self }
	function connection.Disconnect(conn)
		conn.Connected = false
	end
	table.insert(self._connections, connection)
	return connection
end

function SignalClass:Once(fn)
	local connection
	connection = self:Connect(function(...)
		connection:Disconnect()
		fn(...)
	end)
	return connection
end

function SignalClass:Fire(...)
	local args = table.pack(...)
	local connections = table.clone(self._connections)
	local waiters = self._waiters
	self._waiters = {}
	for _, connection in connections do
		if connection.Connected then
			spawnThread(connection._fn, table.unpack(args, 1, args.n))
		end
	end
	for _, co in waiters do
		resumeThread(co, table.unpack(args, 1, args.n))
	end
end

function SignalClass:Wait()
	return coroutine.yield({
		__onSuspend = function(co)
			table.insert(self._waiters, co)
		end,
	})
end

-- FakeInstance (pola WaitForChild minimal; Instance penuh = T07) -----

local FakeInstanceClass = {}
FakeInstanceClass.__index = FakeInstanceClass

function FakeInstanceClass.new(name)
	return setmetatable({
		Name = name,
		Parent = nil,
		ChildAdded = SignalClass.new(),
		_children = {},
	}, FakeInstanceClass)
end

function FakeInstanceClass:FindFirstChild(name)
	return self._children[name]
end

function FakeInstanceClass:AddChild(child)
	self._children[child.Name] = child
	child.Parent = self
	self.ChildAdded:Fire(child)
	-- Resume waiter WaitForChild yang cocok tepat satu kali:
	-- waiter dicabut sebelum resume, jadi remove/add lagi sesudahnya
	-- tidak me-resume thread yang sama dua kali.
	local remaining = {}
	local toResume = {}
	for _, waiter in childWaiters do
		if waiter.parent == self and waiter.name == child.Name then
			table.insert(toResume, waiter)
		else
			table.insert(remaining, waiter)
		end
	end
	childWaiters = remaining
	for _, waiter in toResume do
		resumeThread(waiter.co, child)
	end
	return child
end

function FakeInstanceClass:RemoveChild(name)
	local child = self._children[name]
	if child ~= nil then
		self._children[name] = nil
		child.Parent = nil
	end
	return child
end

function FakeInstanceClass:WaitForChild(name, timeout)
	local existing = self._children[name]
	if existing ~= nil then
		return existing
	end
	local deadline = nil
	if timeout ~= nil then
		deadline = now + math.max(timeout, 0)
	end
	return coroutine.yield({
		__onSuspend = function(co)
			table.insert(childWaiters, {
				parent = self,
				name = name,
				co = co,
				deadline = deadline,
			})
		end,
	})
end

-- Raw event dari JS ---------------------------------------------------

local function rawSignal(name)
	local signal = rawSignals[name]
	if signal == nil then
		signal = SignalClass.new()
		rawSignals[name] = signal
	end
	return signal
end

local SchedulerLib = {}

function SchedulerLib.onRaw(name, fn)
	return rawSignal(name):Connect(fn)
end

function SchedulerLib.now()
	return now
end

-- Step ----------------------------------------------------------------

local function step(dt)
	now += dt

	-- (1) Raw event antre FIFO.
	local rawSnapshot = rawQueue
	rawQueue = {}
	for _, event in rawSnapshot do
		rawSignal(event.name):Fire(table.unpack(event.args, 1, event.args.n))
	end

	-- (2) Defer snapshot FIFO; defer yang dibuat selama step ini
	-- menunggu step berikutnya.
	local deferSnapshot = deferred
	deferred = {}
	table.sort(deferSnapshot, function(a, b)
		return a.seq < b.seq
	end)
	for _, item in deferSnapshot do
		resumeThread(item.co, table.unpack(item.args, 1, item.args.n))
	end

	-- (3) Timer jatuh tempo snapshot: wake naik, lalu seq FIFO.
	local due = {}
	local pending = {}
	for _, timer in timers do
		if timer.wake <= now + EPS then
			table.insert(due, timer)
		else
			table.insert(pending, timer)
		end
	end
	timers = pending
	table.sort(due, function(a, b)
		if a.wake ~= b.wake then
			return a.wake < b.wake
		end
		return a.seq < b.seq
	end)
	for _, timer in due do
		if timer.waitStart ~= nil then
			resumeThread(timer.co, now - timer.waitStart)
		else
			resumeThread(timer.co, table.unpack(timer.args, 1, timer.args.n))
		end
	end

	-- WaitForChild timeout yang lewat: resume nil + warn (Roblox
	-- memperingatkan infinite yield; di sini timeout eksplisit).
	local remainingWaiters = {}
	local expired = {}
	for _, waiter in childWaiters do
		if waiter.deadline ~= nil and waiter.deadline <= now + EPS then
			table.insert(expired, waiter)
		else
			table.insert(remainingWaiters, waiter)
		end
	end
	childWaiters = remainingWaiters
	for _, waiter in expired do
		warn(
			`WaitForChild("{waiter.name}") timed out after waiting; returning nil`
		)
		resumeThread(waiter.co, nil)
	end

	return now
end

-- Pasang global + dispatch untuk JS -----------------------------------

-- Global bare (bukan _G: _G luau-web readonly dan terpisah dari
-- global bare — terverifikasi T02).
task = taskLib
Signal = SignalClass
FakeInstance = FakeInstanceClass
Scheduler = SchedulerLib

return function(action, ...)
	if action == "step" then
		local dt = ...
		return step(dt)
	elseif action == "fireRaw" then
		local packedAll = table.pack(...)
		local name = packedAll[1]
		local packed = { n = packedAll.n - 1 }
		for i = 2, packedAll.n do
			packed[i - 1] = packedAll[i]
		end
		table.insert(rawQueue, { name = name, args = packed })
		return #rawQueue
	elseif action == "now" then
		return now
	elseif action == "stats" then
		return now, #timers, #deferred, #rawQueue, #childWaiters
	else
		error(`scheduler dispatch: unknown action "{tostring(action)}"`)
	end
end
