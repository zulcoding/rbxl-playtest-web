/** Path manifest portabel: tanpa query, fragmen, percent-escape, atau traversal. */
export function isLocalAssetPath(path: unknown): path is string {
  return typeof path === 'string' && /^(?!\/\/)[\w./-]+$/.test(path)
    && !/[^\w./-]/.test(path) && !path.split('/').includes('..')
    && /[\w-]/.test(path.split('/').at(-1) ?? '');
}

export function isLocalMeshPath(path: unknown): path is string {
  return isLocalAssetPath(path) && /\.(obj|gltf|glb)$/i.test(path);
}

export function isLocalSoundPath(path: unknown): path is string {
  return isLocalAssetPath(path) && /\.(wav|mp3|ogg)$/i.test(path);
}

/** Klip animasi lokal = dokumen KeyframeSequence JSON (ADR-0052). */
export function isLocalAnimationPath(path: unknown): path is string {
  return isLocalAssetPath(path) && /\.json$/i.test(path);
}
