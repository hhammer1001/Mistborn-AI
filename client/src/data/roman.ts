/** Roman numeral, for the Ministry's filing counts. */
export function toRoman(n: number): string {
  const m: [string, number][] = [
    ["M", 1000], ["CM", 900], ["D", 500], ["CD", 400],
    ["C", 100], ["XC", 90], ["L", 50], ["XL", 40],
    ["X", 10], ["IX", 9], ["V", 5], ["IV", 4], ["I", 1],
  ];
  let out = "";
  for (const [r, v] of m) while (n >= v) { out += r; n -= v; }
  return out;
}
