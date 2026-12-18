import { describe, expect, it } from "vitest";
import { noRoomFor, storageFree, storageLevel, storageLevelReached, storageMessage, storagePercent } from "@/lib/storage-quota";
import { formatBytes } from "@/lib/upload-client";
import { folderNameProblem, renamedFile, sameFolderName, splitFileName } from "@/lib/vault-names";

const GB = 1e9;
const at = (usedBytes: number) => ({ usedBytes, quotaBytes: 2 * GB });

describe("each person's storage", () => {
  it("reads in the units people expect, up to the 2 GB allowance", () => {
    expect(formatBytes(2 * GB)).toBe("2 GB");
    expect(formatBytes(1.25 * GB)).toBe("1.25 GB");
    // Never reads as the whole allowance before it is.
    expect(formatBytes(1_999_990_000)).toBe("1.99 GB");
    expect(formatBytes(12_400_000)).toBe("12.4 MB");
    expect(formatBytes(0)).toBe("0 KB");
  });

  it("warns from 80% and again from 90%, and is full when nothing more fits", () => {
    expect(storageLevel(at(1.59 * GB))).toBe("ok");
    expect(storageLevel(at(1.6 * GB))).toBe("high");
    expect(storageLevel(at(1.8 * GB))).toBe("critical");
    expect(storageLevel(at(2 * GB))).toBe("full");
    expect(storageLevel(at(2.1 * GB))).toBe("full");
    expect(storageFree(at(2.1 * GB))).toBe(0);
    expect(storageMessage(at(GB))).toBeNull();
    expect(storageMessage(at(1.62 * GB))).toBe("You've used 81% of your 2 GB storage.");
    expect(storageMessage(at(1.85 * GB))).toMatch(/^You've used 92% of your 2 GB storage\. Delete files/);
    expect(storageMessage(at(2 * GB))).toMatch(/^Your storage is full \(2 GB\)\. Delete files you no longer need/);
  });

  it("shows a percentage that never claims full before it is", () => {
    expect(storagePercent(at(0))).toBe("0%");
    expect(storagePercent(at(1_000_000))).toBe("<1%");
    expect(storagePercent(at(0.75 * GB))).toBe("37%");
    expect(storagePercent(at(1.9999 * GB))).toBe("99%");
    expect(storagePercent(at(2 * GB))).toBe("100%");
  });

  it("notes a level once, as usage grows into it", () => {
    expect(storageLevelReached(at(1.5 * GB), at(1.61 * GB))).toBe("high");
    expect(storageLevelReached(at(1.61 * GB), at(1.7 * GB))).toBeNull();
    expect(storageLevelReached(at(1.5 * GB), at(1.95 * GB))).toBe("critical");
    expect(storageLevelReached(at(1.95 * GB), at(2 * GB))).toBe("full");
    // Freeing space isn't news.
    expect(storageLevelReached(at(1.95 * GB), at(1.5 * GB))).toBeNull();
  });

  it("refuses a batch that doesn't fit, saying how much is free", () => {
    expect(noRoomFor([10_000_000, 5_000_000], at(1.9 * GB))).toBeNull();
    expect(noRoomFor([20_000_000], at(1.99 * GB))).toBe("This file needs 20.0 MB, but only 10.0 MB of your 2 GB is free. Delete files you no longer need to free up space.");
    expect(noRoomFor([6_000_000, 6_000_000], at(1.99 * GB))).toMatch(/^These files need 12\.0 MB, but only 10\.0 MB/);
    expect(noRoomFor([1], at(2 * GB))).toMatch(/^Your storage is full/);
  });
});

describe("names in the vault", () => {
  it("take folder names people would type, and spot the same name twice", () => {
    expect(folderNameProblem("Lease agreements 2026")).toBeNull();
    expect(folderNameProblem("  ")).toBe("Give the folder a name");
    expect(folderNameProblem("a/b")).toMatch(/can't contain/);
    expect(folderNameProblem("x".repeat(81))).toBe("Use at most 80 characters");
    expect(sameFolderName("Leases", " leases ")).toBe(true);
    expect(sameFolderName("Leases", "Leases 2026")).toBe(false);
  });

  it("rename a file's name and keep its extension, so its type can't change", () => {
    expect(splitFileName("Lease (signed).pdf")).toEqual({ base: "Lease (signed)", ext: ".pdf" });
    expect(splitFileName("README")).toEqual({ base: "README", ext: "" });
    expect(splitFileName(".env")).toEqual({ base: ".env", ext: "" });
    expect(renamedFile("Lease (signed).pdf", " Prestige lease 2026 ")).toEqual({ name: "Prestige lease 2026.pdf" });
    // Typing an extension doesn't change the type: the real one is kept after it.
    expect(renamedFile("scan.pdf", "scan.exe")).toEqual({ name: "scan.exe.pdf" });
    expect(renamedFile("scan.pdf", "  ")).toEqual({ problem: "Give the file a name" });
    expect(renamedFile("scan.pdf", "a:b")).toEqual({ problem: expect.stringMatching(/can't contain/) });
  });
});
