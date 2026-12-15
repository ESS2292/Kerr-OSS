/** The desktop app serves its own page on the first of these that is free; each has its own page storage. Kerr starts at
 * 18799: OpenMausBot, which Kerr was forked from and which often runs beside it, holds 8799, and trying it first cost every
 * launch a server start that found it taken (and, when the check raced, a crash and a 40 s retry). */
export const DESKTOP_PORTS = Object.freeze([18799, 28799, 8799]);
