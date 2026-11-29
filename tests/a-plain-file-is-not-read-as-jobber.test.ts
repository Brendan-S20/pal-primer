// A plain CSV is not a Jobber export. The column names that name the client
// in anyone's file (client_name) counted toward every vendor's score through
// the dog presets, so "client_name,frequency,price,day" scored as Jobber,
// whose plan preset does not read client_name. The client's name was then
// kept as an office note and the preview refused the file (#1069).
import { describe, expect, it } from "vitest";
import { autoMap, detectImportSource } from "@/lib/imports.functions";

describe("a plain file is not read as a vendor's export", () => {
  it.each([
    ["the plans file", ["client_name", "frequency", "price", "day"]],
    [
      "HoundStack's own plans template",
      ["client_id", "client_name", "frequency", "price", "day", "start_date", "dogs"],
    ],
    [
      "HoundStack's own balances template",
      ["client_id", "client_name", "balance", "due_date", "note"],
    ],
  ])("%s keeps the chosen source", (_label, headers) => {
    expect(detectImportSource(headers)).toBeNull();
  });

  it("the generic preset maps the client's name", () => {
    const headers = ["client_name", "frequency", "price", "day"];
    expect(autoMap("generic_csv", headers, "services").client_name).toBe("client_name");
  });
});
