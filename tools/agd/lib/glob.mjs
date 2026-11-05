// Minimal glob matcher for repository-relative POSIX paths.
// Supported: `**` (any number of path segments), `*` (within a segment), `?`, and `{a,b}`.

const cache = new Map();

export function globToRegExp(glob) {
  const key = glob;
  if (cache.has(key)) return cache.get(key);
  let re = "";
  let i = 0;
  let inGroup = false;
  while (i < glob.length) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const atStart = i === 0 || glob[i - 1] === "/";
        const atEnd = i + 2 === glob.length || glob[i + 2] === "/";
        if (atStart && atEnd) {
          // `**/` matches zero or more directories; trailing `**` matches everything below.
          if (glob[i + 2] === "/") {
            re += "(?:.*/)?";
            i += 3;
          } else {
            re += ".*";
            i += 2;
          }
          continue;
        }
        re += ".*";
        i += 2;
        continue;
      }
      re += "[^/]*";
    } else if (c === "?") {
      re += "[^/]";
    } else if (c === "{") {
      inGroup = true;
      re += "(?:";
    } else if (c === "}" && inGroup) {
      inGroup = false;
      re += ")";
    } else if (c === "," && inGroup) {
      re += "|";
    } else {
      re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
    }
    i++;
  }
  const compiled = new RegExp(`^${re}$`);
  cache.set(key, compiled);
  return compiled;
}

export function matchGlob(path, glob) {
  const p = path.replace(/^\.\//, "");
  if (glob.endsWith("/")) glob += "**";
  return globToRegExp(glob).test(p);
}

export function matchAny(path, globs = []) {
  return globs.some((g) => matchGlob(path, g));
}

/** Literal leading part of a glob (up to the first wildcard), used to detect paths mentioned in shell commands. */
export function literalPrefix(glob) {
  const idx = glob.search(/[*?{[]/);
  const prefix = idx === -1 ? glob : glob.slice(0, idx);
  return prefix.replace(/^\.\//, "");
}
