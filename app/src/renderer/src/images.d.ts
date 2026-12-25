// Vite resolves image imports to the bundled file's URL.
declare module "*.png" {
  const url: string;
  export default url;
}
