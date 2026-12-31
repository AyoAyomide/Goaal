// Sizes the user gave to open task cards, kept on this device. A card without one fits its content.
import { reactive } from 'vue';
import { mayKeepCopy, personKey } from '../local-api.ts';

const STORAGE_KEY = personKey('goaal_card_sizes_v1');
const MAX_SAVED = 200;
export const MIN_CARD = { width: 260, height: 180 };
export const MAX_CARD = { width: 1000, height: 1200 };

export interface CardSize { width: number; height: number }

const clamp = (value: number, min: number, max: number): number => Math.round(Math.min(max, Math.max(min, value)));

function load(): [string, CardSize][] {
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
        if (!Array.isArray(saved)) return [];
        return saved.filter((entry): entry is [string, CardSize] =>
            Array.isArray(entry) && typeof entry[0] === 'string' && Number.isFinite(entry[1]?.width) && Number.isFinite(entry[1]?.height));
    } catch { return []; }
}

const sizes = reactive(new Map<string, CardSize>(load()));

export const cardSize = (nodeId: string): CardSize | undefined => sizes.get(nodeId);

export function setCardSize(nodeId: string, width: number, height: number): void {
    sizes.set(nodeId, {
        width: clamp(width, MIN_CARD.width, MAX_CARD.width),
        height: clamp(height, MIN_CARD.height, MAX_CARD.height),
    });
}

export function resetCardSize(nodeId: string): void {
    sizes.delete(nodeId);
    saveCardSizes();
}

export function saveCardSizes(): void {
    if (!mayKeepCopy()) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...sizes].slice(-MAX_SAVED))); }
    catch { /* Keep the sizes for this visit. */ }
}
