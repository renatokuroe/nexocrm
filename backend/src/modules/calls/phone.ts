// Phone helpers shared by the call providers and the 3C Plus sync

/**
 * Converts a stored Brazilian phone into E.164 (+55DDDNUMBER).
 * Accepts numbers with or without country code, trunk zero or formatting.
 */
export function toE164BrazilPhone(raw: string | null | undefined): string | null {
    let digits = (raw || "").replace(/\D/g, "").replace(/^0+/, "");
    if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
        digits = digits.slice(2);
    }
    if (digits.length !== 10 && digits.length !== 11) return null;
    return `+55${digits}`;
}
