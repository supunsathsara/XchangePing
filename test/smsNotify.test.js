import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatMobileNumber } from "../smsNotify.js";

describe("formatMobileNumber", () => {
  it("accepts common Sri Lankan mobile formats", () => {
    assert.equal(formatMobileNumber("0771234567"), "94771234567");
    assert.equal(formatMobileNumber("077 123 4567"), "94771234567");
    assert.equal(formatMobileNumber("+94 77 123 4567"), "94771234567");
    assert.equal(formatMobileNumber("94771234567"), "94771234567");
    assert.equal(formatMobileNumber("771234567"), "94771234567");
    assert.equal(formatMobileNumber("0094 77 123 4567"), "94771234567");
    assert.equal(formatMobileNumber(771234567), "94771234567");
  });

  it("rejects invalid numbers instead of silently mangling them", () => {
    const badNumbers = [
      "",
      "abc",
      "12345",
      "07712345", // too short
      "07123456789", // too long (extra digit)
      "0112345678", // landline, not mobile
      "947712345678", // too long with country code
      "94112345678", // country code but not a mobile number
    ];
    for (const bad of badNumbers) {
      assert.throws(
        () => formatMobileNumber(bad),
        /Invalid Sri Lankan mobile number/,
        `expected ${JSON.stringify(bad)} to be rejected`
      );
    }
  });
});
