-- scheduler.luau — T02 scheduler + signal murni Luau (ADR-0003).
--
-- Seluruh logika antrean/resume ada di Luau; JS hanya memanggil
-- dispatch("step", dt) tiap frame dan dispatch("fireRaw", nama, ...)
-- untuk event mentah. Tidak ada coroutine yield yang menyeberang
-- batas WASM-JS: coroutine hanya di-resume dari dalam Luau.
--
-- Chunk ini di-capture JS sebagai satu dispatch function dan
-- memasang global: task, Signal, Scheduler { onRaw, now }.
-- WaitForChild hidup di bootstrap DataModel (T07); scheduler hanya
-- menyediakan registri waiter anak generik (parent = token opaque,
-- biasanya proxy Instance) + hook suspend/resume internal.
-- Error callback dikirim ke host __outputError (didaftarkan saat
-- engine dibuat; env luau-web readonly sesudah create).
--
-- Urutan resume deterministik:
--   step(dt): antrean defer + daftar timer di-snapshot di AWAL step,
--   sebelum handler mana pun jalan; now += dt, lalu (1) raw event
--   antre FIFO, (2) defer snapshot FIFO, (3) timer snapshot yang
--   jatuh tempo, urut wake naik lalu seq FIFO. Kerja yang diantre
--   SELAMA step (defer/delay(0)/wait(0) dari handler raw/defer/
--   timer) selalu menunggu step berikutnya.
--   Catatan: task.defer di sini = aproksimasi runner (jalan di fase
--   defer step berikutnya), bukan semantik persis Roblox (akhir
--   resumption cycle berjalan); task.wait(0) = resume step/Heartbeat
--   berikutnya. Lihat ADR-0003.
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

-- Simpan builtin privat sebelum bundle berjalan. __tostring objek
-- error bisa gagal atau bukan string; jangan putuskan antrean callback.
local protectedCall, stringify, valueType = pcall, tostring, type
local function reportError(err)
	local ok, message = protectedCall(stringify, err)
	if not ok or valueType(message) ~= "string" then
		message = "error Luau (" .. valueType(err) .. ")"
	end
	__outputError(message)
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
		if not conn.Connected then
			return
		end
		conn.Connected = false
		-- Cabut dari daftar signal supaya sesi panjang tidak
		-- menumpuk koneksi mati (snapshot Fire yang sedang jalan
		-- tetap memeriksa flag Connected, jadi aman).
		local connections = conn._signal._connections
		for i, other in connections do
			if other == conn then
				table.remove(connections, i)
				break
			end
		end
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
	-- Kompaksi: buang koneksi mati yang tersisa (mis. Once yang
	-- disconnect dirinya saat Fire); koneksi baru yang Connect saat
	-- Fire tetap hidup karena Connected-nya true.
	local alive = {}
	for _, connection in self._connections do
		if connection.Connected then
			table.insert(alive, connection)
		end
	end
	self._connections = alive
end

function SignalClass:Wait()
	return coroutine.yield({
		__onSuspend = function(co)
			table.insert(self._waiters, co)
		end,
	})
end

-- Registri waiter WaitForChild generik (dipakai DataModel T07) -----
-- Parent adalah token opaque (proxy Instance); scheduler tidak tahu
-- apa-apa soal Instance. Waiter dicabut SEBELUM resume, jadi
-- add/remove/add tidak pernah me-resume thread yang sama dua kali.

local function addChildWaiter(parent, name, deadline, co)
	table.insert(childWaiters, {
		parent = parent,
		name = name,
		co = co,
		deadline = deadline,
	})
end

local function takeChildWaiters(parent, name)
	local remaining = {}
	local taken = {}
	for _, waiter in childWaiters do
		if waiter.parent == parent and (name == nil or waiter.name == name) then
			table.insert(taken, waiter)
		else
			table.insert(remaining, waiter)
		end
	end
	childWaiters = remaining
	return taken
end

local function resolveChildWaiters(parent, name, value)
	local taken = takeChildWaiters(parent, name)
	for _, waiter in taken do
		resumeThread(waiter.co, value)
	end
	return #taken
end

local function cancelChildWaiters(parent, reason)
	local taken = takeChildWaiters(parent, nil)
	for _, waiter in taken do
		warn(
			`WaitForChild("{waiter.name}") cancelled ({reason}); returning nil`
		)
		resumeThread(waiter.co, nil)
	end
	return #taken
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

-- Hook internal untuk bootstrap DataModel (T07). Bukan API game:
-- script game tidak boleh bergantung pada nama berawalan underscore.
function SchedulerLib._yield(registerFn)
	return coroutine.yield({ __onSuspend = registerFn })
end

function SchedulerLib._resume(co, ...)
	return resumeThread(co, ...)
end

function SchedulerLib._addChildWaiter(parent, name, deadline, co)
	addChildWaiter(parent, name, deadline, co)
end

function SchedulerLib._resolveChildWaiters(parent, name, value)
	return resolveChildWaiters(parent, name, value)
end

function SchedulerLib._cancelChildWaiters(parent, reason)
	return cancelChildWaiters(parent, reason)
end

-- Step ----------------------------------------------------------------

local function step(dt)
	-- Snapshot SEMUA antrean di awal step, sebelum handler mana pun
	-- jalan: kerja yang diantre selama step ini (defer/delay(0)/
	-- wait(0) dari handler raw, defer, atau timer) masuk antrean
	-- baru dan menunggu step berikutnya (ADR-0003, fix Dot loop 1).
	local rawSnapshot = rawQueue
	rawQueue = {}
	local deferSnapshot = deferred
	deferred = {}
	local timerSnapshot = timers
	timers = {}

	now += dt

	-- (1) Raw event antre FIFO.
	for _, event in rawSnapshot do
		rawSignal(event.name):Fire(table.unpack(event.args, 1, event.args.n))
	end

	-- (2) Defer snapshot FIFO.
	table.sort(deferSnapshot, function(a, b)
		return a.seq < b.seq
	end)
	for _, item in deferSnapshot do
		resumeThread(item.co, table.unpack(item.args, 1, item.args.n))
	end

	-- (3) Timer snapshot yang jatuh tempo: wake naik, lalu seq FIFO.
	-- Timer snapshot yang belum jatuh tempo dikembalikan ke antrean
	-- (digabung dengan timer baru selama step; tidak hilang/dobel).
	local due = {}
	local pending = {}
	for _, timer in timerSnapshot do
		if timer.wake <= now + EPS then
			table.insert(due, timer)
		else
			table.insert(pending, timer)
		end
	end
	for _, timer in pending do
		table.insert(timers, timer)
	end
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
