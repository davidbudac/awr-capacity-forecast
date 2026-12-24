import type { ServerEvent } from "../shared/domain.ts";

/** In-process fan-out to the open event streams and to the parts of the server that react to a finished task. */
export class EventBus {
  readonly #listeners = new Set<(e: ServerEvent) => void>();
  emit(e: ServerEvent) {
    for (const l of this.#listeners) l(e);
  }
  subscribe(l: (e: ServerEvent) => void): () => void {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  }
}
