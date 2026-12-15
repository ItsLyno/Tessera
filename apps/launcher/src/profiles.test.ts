import { describe, expect, it } from "vitest";
import type { OwnInstance, ProfileRow } from "./api";
import { profileActions } from "./profiles";

const own = (name: string, active = false): ProfileRow => ({ name, active });
const instance = (active: boolean, profiles: ProfileRow[]): OwnInstance => ({ kind: "own", name: "MO2", dir: "D:/MO2", active, profiles });

describe("profile actions", () => {
  it("edit the player's profiles of the active instance, deleting only when another is left", () => {
    const i = instance(true, [own("Default", true), own("Test")]);
    expect(profileActions(i, i.profiles[0])).toEqual(["rename", "copy", "delete"]);
    expect(profileActions(i, i.profiles[1])).toEqual(["open", "rename", "copy", "delete"]);
    const single = instance(true, [own("Default", true)]);
    expect(profileActions(single, single.profiles[0])).toEqual(["rename", "copy"]);
  });

  it("only open profiles of another instance", () => {
    const other = instance(false, [own("Default"), own("Test")]);
    expect(profileActions(other, other.profiles[0])).toEqual(["open"]);
  });
});
