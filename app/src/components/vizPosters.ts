/** Still pictures of the official visualizers, by bundle id. Made by
 *  scripts/preview-capture.ts and shipped with the app, because an installed
 *  bundle holds only its manifest and code. */
const files = import.meta.glob<string>('../assets/posters/*.webp', { eager: true, query: '?url', import: 'default' });

const posters = new Map(Object.entries(files).map(([path, url]) => [path.replace(/^.*\/|\.webp$/g, ''), url]));

export const posterFor = (bundleId: string): string | null => posters.get(bundleId) ?? null;
