import type * as THREE from 'three';
import type { Collider, Vec3 } from '../character/aabb';
import {
  mergePromptEntries,
  type PlaytestContexts,
} from '../luau/DataModel';
import type { HudViewport } from './DomHud';
import type { PromptOverlay } from './PromptOverlay';

/**
 * Replay ack CAS satu press keyboard ke prompt yang dipin
 * saat keydown (jalur produksi main + tes integrasi memakai
 * fungsi yang sama, Dot PR85 loop5):
 * 1. replikasi server->client dulu, supaya perubahan server
 *    mutakhir di salinan client;
 * 2. snapshot server lalu client terakhir (CAS jalan di
 *    client, mutasinya paling baru);
 * 3. merge dengan requireClientAgreement — divergensi
 *    salinan client yang tersisa (mis. callback Begin
 *    mengganti KeyboardKeyCode bundle E->F) membuang prompt
 *    dari revalidasi, pin basi tidak trigger;
 * 4. keadaan spasial/lepas dibaca ulang sesudah snapshot,
 *    karena avatar/kamera/keyup bisa berubah selama
 *    snapshot diambil.
 * Hold dihitung mulai replay ini di overlay, tanpa kredit
 * interval ack->snapshot, dan frame pertama sesudah replay
 * di-clamp overlay ke irisan sejak replay sampai timestamp
 * batas frame itu (bukan seluruh dt sejak render
 * sebelumnya, bukan jam sesudah proyeksi; Dot PR85
 * loop6/loop7 P2-1). Snapshot aktivasi yang diterima
 * overlay dibawa sampai dispatch dan fingerprint-nya
 * dicek ulang otoritas tepat sebelum Triggered di-emit
 * (loop6/loop7 P2-2). Kegagalan snapshot/replikasi melempar ke
 * pemanggil (keputusan Pass/lompat press tidak ikut
 * dibatalkan).
 */
export async function replayPinnedPromptAfterCas(args: {
  contexts: PlaytestContexts;
  overlay: PromptOverlay;
  code: string;
  pinnedId: string;
  released: () => boolean;
  isCancelled?: () => boolean;
  spatial: () => {
    avatar: Vec3;
    colliders: readonly Collider[];
    camera: THREE.PerspectiveCamera;
    viewport: HudViewport;
  };
}): Promise<boolean> {
  if (args.isCancelled?.()) return false;
  await args.contexts.syncReplication();
  const serverPrompts = await args.contexts.server.promptSnapshot();
  const clientPrompts = await args.contexts.client.promptSnapshot();
  if (args.isCancelled?.()) return false;
  const spatial = args.spatial();
  return args.overlay.replayPinned(
    args.code, args.pinnedId, args.released(), {
      entries: mergePromptEntries(serverPrompts, clientPrompts, {
        requireClientAgreement: true,
      }),
      avatar: spatial.avatar,
      colliders: spatial.colliders,
      camera: spatial.camera,
      viewport: spatial.viewport,
    },
  );
}
