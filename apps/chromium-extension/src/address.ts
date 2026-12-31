export function address(value: string): string {
  try {
    const url = new URL(value);
    if (!/^#[!/]/.test(url.hash)) url.hash = "";
    return url.href;
  } catch {
    return value;
  }
}
