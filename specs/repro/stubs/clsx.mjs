// Test stand-in for clsx / tailwind-merge (only `cn()` in lib/utils.ts uses them).
export const clsx = (...a) => a.filter(Boolean).join(' ');
export const twMerge = (s) => s;
export default clsx;
