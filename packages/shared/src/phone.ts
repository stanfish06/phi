import {
  isSupportedCountry,
  parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js";

export function normalizeCountry(value: string): CountryCode {
  const country = value.trim().toUpperCase();
  if (!isSupportedCountry(country)) {
    throw new Error(`unsupported country code: ${value}`);
  }
  return country;
}

export function parseE164PhoneNumber(value: string): string {
  const phone = parsePhoneNumberFromString(value.trim());
  if (!phone || !phone.isValid() || !phone.number.startsWith("+")) {
    throw new Error(`invalid E.164 phone number: ${value}`);
  }
  return phone.number;
}

export function normalizePhone(
  value: string | null | undefined,
  defaultCountry: CountryCode,
): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const phone = parsePhoneNumberFromString(trimmed, defaultCountry);
    if (!phone || !phone.isValid() || !phone.number.startsWith("+")) return null;
    return phone.number;
  } catch {
    return null;
  }
}
