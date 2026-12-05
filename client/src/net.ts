import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, HandshakeAuth, ServerToClientEvents } from '../../shared/events';

export type GameSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/**
 * Adresa servera: u produkciji ista adresa (undefined).
 * U razvoju: VITE_SERVER_URL iz client/.env.local (npr. Render), ili prazno → Vite proxy na localhost:3000.
 */
const SERVER_URL = (import.meta.env.VITE_SERVER_URL as string | undefined) || undefined;

export function connect(auth: HandshakeAuth | ((cb: (data: HandshakeAuth) => void) => void)): GameSocket {
  return io(SERVER_URL, { auth: auth as never });
}

/** Razlika između sata servera i telefona (za stepEndsAt). */
export class ServerClock {
  private offset = 0;
  sync(serverNow: number): void {
    this.offset = serverNow - Date.now();
  }
  /** Lokalno vreme (Date.now) koje odgovara datom serverskom trenutku. */
  toLocal(serverTime: number): number {
    return serverTime - this.offset;
  }
}

/** localStorage može da baci grešku (privatni režim, zaštićen iframe) — koristimo ga oprezno. */
export const store = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string): void {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* nije dostupno */
    }
  },
  remove(k: string): void {
    try {
      localStorage.removeItem(k);
    } catch {
      /* nije dostupno */
    }
  },
};
