/* @vitest-environment node */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  consumePackagePublishUploadTicketInternal,
  consumeSkillPublishUploadTicketInternal,
  createSkillPublishUploadForUserInternal,
} from "./uploads";

type ConsumeArgs = {
  uploadTicket: string;
  storageId: string;
  auth: { kind: "user"; userId: string } | { kind: "github-actions"; publishTokenId: string };
};

type ConsumeSkillArgs = {
  uploadTicket: string;
  storageId: string;
  userId: string;
};

type CreateSkillArgs = { userId: string };

type WrappedHandler<TArgs> = {
  _handler: (ctx: unknown, args: TArgs) => Promise<void>;
};

const consumeHandler = (
  consumePackagePublishUploadTicketInternal as unknown as WrappedHandler<ConsumeArgs>
)._handler;

const consumeSkillHandler = (
  consumeSkillPublishUploadTicketInternal as unknown as WrappedHandler<ConsumeSkillArgs>
)._handler;

const createSkillUploadHandler = (
  createSkillPublishUploadForUserInternal as unknown as WrappedHandler<CreateSkillArgs>
)._handler;

function makeCtx(ticket: Record<string, unknown> | null, storage: Record<string, unknown> | null) {
  return {
    db: {
      get: vi.fn(async () => ticket),
      insert: vi.fn(),
      normalizeId: vi.fn(),
      patch: vi.fn(),
      query: vi.fn(),
      replace: vi.fn(),
      delete: vi.fn(),
      system: {
        get: vi.fn(async () => storage),
        query: vi.fn(),
      },
    },
  };
}

describe("package publish upload tickets", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("consumes a fresh upload ticket for the same user", async () => {
    vi.spyOn(Date, "now").mockReturnValue(2_000);
    const ctx = makeCtx(
      {
        _id: "packagePublishUploadTickets:1",
        kind: "user",
        userId: "users:1",
        createdAt: 1_000,
        expiresAt: 10_000,
      },
      { _id: "storage:1", _creationTime: 1_500 },
    );

    await consumeHandler(ctx, {
      uploadTicket: "packagePublishUploadTickets:1",
      storageId: "storage:1",
      auth: { kind: "user", userId: "users:1" },
    });

    expect(ctx.db.system.get).toHaveBeenCalledWith("_storage", "storage:1");
    expect(ctx.db.patch).toHaveBeenCalledWith("packagePublishUploadTickets:1", {
      usedAt: 2_000,
      storageId: "storage:1",
    });
  });

  it("allows retrying a used upload ticket for the same user and storage id", async () => {
    vi.spyOn(Date, "now").mockReturnValue(3_000);
    const ctx = makeCtx(
      {
        _id: "packagePublishUploadTickets:1",
        kind: "user",
        userId: "users:1",
        createdAt: 1_000,
        expiresAt: 10_000,
        usedAt: 2_000,
        storageId: "storage:1",
      },
      { _id: "storage:1", _creationTime: 1_500 },
    );

    await consumeHandler(ctx, {
      uploadTicket: "packagePublishUploadTickets:1",
      storageId: "storage:1",
      auth: { kind: "user", userId: "users:1" },
    });

    expect(ctx.db.patch).not.toHaveBeenCalled();
  });

  it("rejects upload tickets from another auth context", async () => {
    vi.spyOn(Date, "now").mockReturnValue(2_000);
    const ctx = makeCtx(
      {
        _id: "packagePublishUploadTickets:1",
        kind: "user",
        userId: "users:1",
        createdAt: 1_000,
        expiresAt: 10_000,
      },
      { _id: "storage:1", _creationTime: 1_500 },
    );

    await expect(
      consumeHandler(ctx, {
        uploadTicket: "packagePublishUploadTickets:1",
        storageId: "storage:1",
        auth: { kind: "user", userId: "users:2" },
      }),
    ).rejects.toThrow("Package tarball upload ticket does not match this publish token");

    expect(ctx.db.patch).not.toHaveBeenCalled();
  });

  it("rejects storage created before the upload ticket", async () => {
    vi.spyOn(Date, "now").mockReturnValue(2_000);
    const ctx = makeCtx(
      {
        _id: "packagePublishUploadTickets:1",
        kind: "github-actions",
        publishTokenId: "packagePublishTokens:1",
        createdAt: 1_000,
        expiresAt: 10_000,
      },
      { _id: "storage:1", _creationTime: 999 },
    );

    await expect(
      consumeHandler(ctx, {
        uploadTicket: "packagePublishUploadTickets:1",
        storageId: "storage:1",
        auth: { kind: "github-actions", publishTokenId: "packagePublishTokens:1" },
      }),
    ).rejects.toThrow("Package tarball upload must be created after its upload ticket");

    expect(ctx.db.patch).not.toHaveBeenCalled();
  });
});

function makeSkillCtx(
  ticket: Record<string, unknown> | null,
  storage: Record<string, unknown> | null,
  user: Record<string, unknown> | null = { _id: "users:1" },
) {
  return {
    db: {
      get: vi.fn(async (id: string) => (id === "users:1" ? user : ticket)),
      insert: vi.fn(async () => "skillPublishUploadTickets:1"),
      normalizeId: vi.fn(),
      patch: vi.fn(),
      query: vi.fn(),
      replace: vi.fn(),
      delete: vi.fn(),
      system: {
        get: vi.fn(async () => storage),
        query: vi.fn(),
      },
    },
    storage: {
      generateUploadUrl: vi.fn(async () => "https://example.convex.cloud/upload/abc"),
    },
  };
}

describe("skill publish upload tickets", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("mints an upload URL and ticket for the requesting user", async () => {
    const ctx = makeSkillCtx(null, null);

    const result = await createSkillUploadHandler(ctx, { userId: "users:1" });

    expect(ctx.db.insert).toHaveBeenCalledWith(
      "skillPublishUploadTickets",
      expect.objectContaining({ userId: "users:1" }),
    );
    expect(result).toEqual({
      uploadUrl: "https://example.convex.cloud/upload/abc",
      uploadTicket: "skillPublishUploadTickets:1",
    });
  });

  it("rejects minting an upload URL for a deactivated user", async () => {
    const ctx = makeSkillCtx(null, null, { _id: "users:1", deactivatedAt: 1 });

    await expect(createSkillUploadHandler(ctx, { userId: "users:1" })).rejects.toThrow(
      "User not found",
    );
    expect(ctx.db.insert).not.toHaveBeenCalled();
  });

  it("consumes a fresh skill bundle upload ticket for the issuing user", async () => {
    vi.spyOn(Date, "now").mockReturnValue(2_000);
    const ctx = makeSkillCtx(
      {
        _id: "skillPublishUploadTickets:1",
        userId: "users:1",
        createdAt: 1_000,
        expiresAt: 10_000,
      },
      { _id: "storage:1", _creationTime: 1_500 },
    );

    await consumeSkillHandler(ctx, {
      uploadTicket: "skillPublishUploadTickets:1",
      storageId: "storage:1",
      userId: "users:1",
    });

    expect(ctx.db.system.get).toHaveBeenCalledWith("_storage", "storage:1");
    expect(ctx.db.patch).toHaveBeenCalledWith("skillPublishUploadTickets:1", {
      usedAt: 2_000,
      storageId: "storage:1",
    });
  });

  it("allows retrying a used skill bundle ticket for the same storage id", async () => {
    vi.spyOn(Date, "now").mockReturnValue(3_000);
    const ctx = makeSkillCtx(
      {
        _id: "skillPublishUploadTickets:1",
        userId: "users:1",
        createdAt: 1_000,
        expiresAt: 10_000,
        usedAt: 2_000,
        storageId: "storage:1",
      },
      { _id: "storage:1", _creationTime: 1_500 },
    );

    await consumeSkillHandler(ctx, {
      uploadTicket: "skillPublishUploadTickets:1",
      storageId: "storage:1",
      userId: "users:1",
    });

    expect(ctx.db.patch).not.toHaveBeenCalled();
  });

  it("rejects a used skill bundle ticket replayed against a different storage id", async () => {
    vi.spyOn(Date, "now").mockReturnValue(3_000);
    const ctx = makeSkillCtx(
      {
        _id: "skillPublishUploadTickets:1",
        userId: "users:1",
        createdAt: 1_000,
        expiresAt: 10_000,
        usedAt: 2_000,
        storageId: "storage:1",
      },
      { _id: "storage:2", _creationTime: 1_500 },
    );

    await expect(
      consumeSkillHandler(ctx, {
        uploadTicket: "skillPublishUploadTickets:1",
        storageId: "storage:2",
        userId: "users:1",
      }),
    ).rejects.toThrow("Skill bundle upload ticket was already used");
    expect(ctx.db.patch).not.toHaveBeenCalled();
  });

  it("rejects a skill bundle ticket claimed by another user", async () => {
    vi.spyOn(Date, "now").mockReturnValue(2_000);
    const ctx = makeSkillCtx(
      {
        _id: "skillPublishUploadTickets:1",
        userId: "users:1",
        createdAt: 1_000,
        expiresAt: 10_000,
      },
      { _id: "storage:1", _creationTime: 1_500 },
    );

    await expect(
      consumeSkillHandler(ctx, {
        uploadTicket: "skillPublishUploadTickets:1",
        storageId: "storage:1",
        userId: "users:2",
      }),
    ).rejects.toThrow("Skill bundle upload ticket does not match this publisher");
    expect(ctx.db.patch).not.toHaveBeenCalled();
  });

  it("rejects an expired skill bundle upload ticket", async () => {
    vi.spyOn(Date, "now").mockReturnValue(20_000);
    const ctx = makeSkillCtx(
      {
        _id: "skillPublishUploadTickets:1",
        userId: "users:1",
        createdAt: 1_000,
        expiresAt: 10_000,
      },
      { _id: "storage:1", _creationTime: 1_500 },
    );

    await expect(
      consumeSkillHandler(ctx, {
        uploadTicket: "skillPublishUploadTickets:1",
        storageId: "storage:1",
        userId: "users:1",
      }),
    ).rejects.toThrow("Skill bundle upload ticket is missing or expired");
    expect(ctx.db.patch).not.toHaveBeenCalled();
  });

  it("rejects skill bundle storage created before its upload ticket", async () => {
    vi.spyOn(Date, "now").mockReturnValue(2_000);
    const ctx = makeSkillCtx(
      {
        _id: "skillPublishUploadTickets:1",
        userId: "users:1",
        createdAt: 1_000,
        expiresAt: 10_000,
      },
      { _id: "storage:1", _creationTime: 999 },
    );

    await expect(
      consumeSkillHandler(ctx, {
        uploadTicket: "skillPublishUploadTickets:1",
        storageId: "storage:1",
        userId: "users:1",
      }),
    ).rejects.toThrow("Skill bundle upload must be created after its upload ticket");
    expect(ctx.db.patch).not.toHaveBeenCalled();
  });
});
