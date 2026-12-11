// The PR a link points at (anchors and sub-pages like /files count), or undefined for anything else.
export function prLinkUrl(href: unknown): string | undefined {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)(?![\w-])/.exec(String(href ?? ''));
  return m ? `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}` : undefined;
}
