import { describe, expect, it } from "vitest";
import { formatValue, mergeDotenv, parseDotenv } from "../src/dotenv.js";

describe("mergeDotenv", () => {
  it("appends to an empty file", () => {
    expect(mergeDotenv("", [["A", "1"], ["B", "2"]])).toBe("A=1\nB=2\n");
  });

  it("replaces in place and keeps everything else", () => {
    const text = "# c\nA=old # comment\n\nexport B = \"q\"\nC=3";
    expect(mergeDotenv(text, [["A", "new"], ["B", "b"], ["D", "d"]])).toBe("# c\nA=new\n\nexport B=b\nC=3\nD=d\n");
  });

  it("keeps CRLF line endings and commented-out keys", () => {
    expect(mergeDotenv("#A=x\r\nX=1\r\n", [["A", "y"]])).toBe("#A=x\r\nX=1\r\nA=y\r\n");
  });

  it("single-quotes values that need it, so $ and backticks are not expanded", () => {
    expect(mergeDotenv("", [["A", 'a b"c']])).toBe("A='a b\"c'\n");
    expect(formatValue("p$HOME`x`")).toBe("'p$HOME`x`'");
    expect(parseDotenv(mergeDotenv("", [["A", "p$HOME`x`"]])).get("A")).toBe("p$HOME`x`");
    expect(formatValue("postgresql://u:p%24w@h.example.com/db?sslmode=require")).toBe(
      "postgresql://u:p%24w@h.example.com/db?sslmode=require",
    );
  });

  it("refuses values that cannot be quoted safely", () => {
    expect(() => formatValue("a'b")).toThrow(/quote/);
    expect(() => formatValue("a\nb")).toThrow(/line break/);
  });

  it("updates every duplicate of a key", () => {
    expect(mergeDotenv("A=1\nA=2\n", [["A", "3"]])).toBe("A=3\nA=3\n");
  });
});

describe("parseDotenv", () => {
  it("reads quoted, exported and commented values", () => {
    const m = parseDotenv("export A=1\nB='x y'\nC=\"q\\\"\"\nD=v # note\n# E=no\n");
    expect(Object.fromEntries(m)).toEqual({ A: "1", B: "x y", C: 'q"', D: "v" });
  });
});
