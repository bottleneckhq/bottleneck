// electron-vite copies `?asset` imports into the build and resolves them to a file path.
declare module "*?asset" {
  const path: string;
  export default path;
}

// Vite inlines `?raw` imports as the file's text.
declare module "*?raw" {
  const text: string;
  export default text;
}
