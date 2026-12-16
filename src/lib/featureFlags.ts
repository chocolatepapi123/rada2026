/**
 * Discover (the swipe deck) is built but hidden for launch week.
 * To switch it on: set VITE_SHOW_DISCOVER=true in your host's environment settings and redeploy.
 * Nothing is deleted: the code and the database stay as they are.
 */
export const DISCOVER_VISIBLE: boolean = import.meta.env?.VITE_SHOW_DISCOVER === 'true';
