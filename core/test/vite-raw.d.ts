/** Vite/Vitest `?raw` imports return the file as a string (used to check config keys against .env.example). */
declare module '*?raw' {
  const content: string;
  export default content;
}
