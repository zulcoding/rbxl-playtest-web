// Satu transaksi memiliki kamera/layer sampai metadata shot selesai dibaca.
export function serializeShots<Spec, Result>(shot: (spec: Spec) => Promise<Result>) {
  let tail = Promise.resolve();
  return (spec: Spec): Promise<Result> => {
    const result = tail.then(() => shot(spec));
    tail = result.then(() => undefined, () => undefined);
    return result;
  };
}
