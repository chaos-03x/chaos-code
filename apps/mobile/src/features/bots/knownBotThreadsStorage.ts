import type { KnownBotThreadStorage } from "@t3tools/client-runtime/bots";
import * as SecureStore from "expo-secure-store";

const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
// Keep each SecureStore entry under its 2048-byte practical limit; the non-secret cache is bounded.
const CHUNK_BYTES = 1800;
const MAX_CHUNKS = 128;
const MANIFEST_MARKER = "known-bot-threads-chunks-v1";

interface ChunkManifest {
  readonly marker: typeof MANIFEST_MARKER;
  readonly chunks: number;
  readonly length: number;
}

const chunkKey = (key: string, index: number): string => `${key}.${index}`;
const chunkCounts = new Map<string, number>();

const parseManifest = (raw: string): ChunkManifest | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (record.marker !== MANIFEST_MARKER) return null;
    const chunks = record.chunks;
    const length = record.length;
    if (
      typeof chunks !== "number" ||
      !Number.isInteger(chunks) ||
      chunks < 0 ||
      chunks > MAX_CHUNKS ||
      typeof length !== "number" ||
      !Number.isInteger(length) ||
      length < 0
    ) {
      return null;
    }
    return { marker: MANIFEST_MARKER, chunks, length };
  } catch {
    return null;
  }
};

const utf8ByteLength = (codePoint: number): number =>
  codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;

const splitChunks = (value: string): string[] => {
  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;
  for (const char of value) {
    const bytes = utf8ByteLength(char.codePointAt(0) ?? 0);
    if (current.length > 0 && currentBytes + bytes > CHUNK_BYTES) {
      chunks.push(current);
      current = "";
      currentBytes = 0;
    }
    current += char;
    currentBytes += bytes;
  }
  if (current.length > 0 || chunks.length === 0) chunks.push(current);
  return chunks;
};

const readKey = (key: string): string | null => {
  try {
    return SecureStore.getItem(key, options);
  } catch {
    return null;
  }
};

const deleteKey = (key: string): void => {
  try {
    void SecureStore.deleteItemAsync(key, options).catch(() => {});
  } catch {
    // A recognition cache must never break navigation or project lists.
  }
};

const deleteChunkRange = (key: string, from: number, to: number): void => {
  for (let index = from; index < to; index += 1) deleteKey(chunkKey(key, index));
};

const previousChunkCount = (key: string, raw: string | null): number => {
  const known = chunkCounts.get(key);
  if (known !== undefined) return known;
  return raw === null ? 0 : (parseManifest(raw)?.chunks ?? 0);
};

/** Synchronous local cache so hidden Bot threads never flicker into project lists. */
export const mobileKnownBotThreadStorage: KnownBotThreadStorage = {
  getItem: (key) => {
    const raw = readKey(key);
    if (raw === null) return null;
    const manifest = parseManifest(raw);
    if (manifest === null) return raw;
    const parts: string[] = [];
    for (let index = 0; index < manifest.chunks; index += 1) {
      const chunk = readKey(chunkKey(key, index));
      if (chunk === null) return null;
      parts.push(chunk);
    }
    chunkCounts.set(key, manifest.chunks);
    const value = parts.join("");
    return value.length === manifest.length ? value : null;
  },
  setItem: (key, value) => {
    try {
      const previousRaw = readKey(key);
      const previousChunks = previousChunkCount(key, previousRaw);
      const chunks = splitChunks(value);
      if (chunks.length > MAX_CHUNKS) return;
      if (chunks.length <= 1) {
        SecureStore.setItem(key, value, options);
        chunkCounts.set(key, 0);
        deleteChunkRange(key, 0, previousChunks);
        return;
      }
      for (let index = 0; index < chunks.length; index += 1) {
        SecureStore.setItem(chunkKey(key, index), chunks[index]!, options);
      }
      SecureStore.setItem(
        key,
        JSON.stringify({ marker: MANIFEST_MARKER, chunks: chunks.length, length: value.length }),
        options,
      );
      chunkCounts.set(key, chunks.length);
      deleteChunkRange(key, chunks.length, previousChunks);
    } catch {
      // A recognition cache must never break navigation or project lists.
    }
  },
  removeItem: (key) => {
    const previousRaw = readKey(key);
    const previousChunks = previousChunkCount(key, previousRaw);
    chunkCounts.delete(key);
    deleteKey(key);
    deleteChunkRange(key, 0, previousChunks);
  },
};
