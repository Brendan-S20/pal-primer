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

  // Time To Pet's dog preset builds its own client_name and client_phone
  // lists, so those two names alone once made a plain file look like its
  // export. A dogs file read as Sweep&Go's loses the dog's name.
  it.each([
    ["a file with the client's name and phone", ["client_name", "client_phone", "price"]],
    [
      "a balances file with the client's phone",
      ["client_name", "client_phone", "balance", "due_date", "note"],
    ],
    [
      "a dogs file with the client's phone",
      ["client_name", "client_phone", "dog_name", "breed", "weight", "notes"],
    ],
    [
      "a dogs file with only the client's name",
      ["client_name", "dog_name", "breed", "weight", "notes"],
    ],
  ])("%s is not read as any vendor's", (_label, headers) => {
    expect(detectImportSource(headers)).toBeNull();
  });

  // Client IDs match only within one source. After a plain clients import, a
  // follow-up file read as a vendor's cannot find those clients by their ID.
  it.each([
    ["properties", ["Client ID", "Street", "City", "Region", "Postal Code", "Phone"]],
    ["dogs", ["Client ID", "Dog Name", "Client Email", "Phone"]],
    ["balances", ["Client ID", "Client Name", "Client Email", "Balance", "Due Date", "Note"]],
  ])("a follow-up %s file keeps the source its clients came in under", (_label, headers) => {
    expect(detectImportSource(headers)).toBeNull();
  });

  it("the generic preset maps the client's name", () => {
    const headers = ["client_name", "frequency", "price", "day"];
    expect(autoMap("generic_csv", headers, "services").client_name).toBe("client_name");
  });
});
