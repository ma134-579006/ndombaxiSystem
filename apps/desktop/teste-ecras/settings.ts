/** Definições em memória, em vez do ficheiro do posto (só para o teste dos ecrãs). */
export const store: { cashierDisplay?: string; mirrorScreens?: boolean } = {};
export const readSettings = () => store;
export const writeSettings = (p: object) => Object.assign(store, p);
