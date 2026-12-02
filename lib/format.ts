/** Whole numbers with thousands separators, the same on the server and in the browser. */
const COUNT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export const formatCount = (n: number): string => COUNT.format(n);
