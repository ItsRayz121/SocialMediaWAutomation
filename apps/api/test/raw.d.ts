// Vite's ?raw imports (file contents as a string), used by tests. A script file, so the wildcard is ambient.
declare module '*?raw' {
  const text: string;
  export default text;
}
