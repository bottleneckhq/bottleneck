import { basename, sep } from "node:path";

interface LocalPaths {
  repoPath: string;
  extraDirectoryPaths: readonly string[];
}

/**
 * The names the API uses for a project's folders on this device, so mods never need a path. Null is
 * the project folder. An extra directory goes by its folder name, with as many parent folders as it
 * takes to tell it from another of the same name.
 */
export function projectDirectories({ repoPath, extraDirectoryPaths }: LocalPaths) {
  const paths = [...new Set(extraDirectoryPaths)].map((path) => ({
    path,
    parts: path.split(sep).filter(Boolean),
  }));
  const extras = paths.map(({ path, parts }) => {
    const ending = (from: string[], length: number) => from.slice(-length).join("/");
    let length = 1;
    while (
      length < parts.length &&
      paths.some(
        (other) => other.path !== path && ending(other.parts, length) === ending(parts, length),
      )
    )
      length++;
    const name = ending(parts, length) || path;
    return { directory: name, name, path };
  });
  return [{ directory: null, name: basename(repoPath) || repoPath, path: repoPath }, ...extras];
}

/** The folder a name from `projectDirectories` means, or undefined when there is none. */
export const projectDirectoryPath = (local: LocalPaths, directory: string | null = null) =>
  projectDirectories(local).find((entry) => entry.directory === directory)?.path;
