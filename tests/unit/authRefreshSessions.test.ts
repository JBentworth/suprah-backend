import crypto from 'crypto';
import mongoose from 'mongoose';

type SessionDoc = {
  _id: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  familyId?: mongoose.Types.ObjectId;
  refreshTokenHash: string;
  expiresAt: Date;
  rotatedAt?: Date;
  revokedAt?: Date;
  authKind?: string;
};

const sessions: SessionDoc[] = [];
const users = new Map<string, any>();

const idOf = (value: unknown) => String((value as { toString?: () => string })?.toString?.() ?? value ?? '');

function matches(doc: SessionDoc, query: Record<string, any>): boolean {
  if (query.$or && !query.$or.some((part: Record<string, any>) => matches(doc, part))) {
    return false;
  }
  for (const [key, expected] of Object.entries(query)) {
    if (key === '$or') continue;
    const actual = (doc as any)[key];
    if (expected && typeof expected === 'object' && !(expected instanceof Date) && !(expected instanceof mongoose.Types.ObjectId) && !Array.isArray(expected)) {
      if ('$exists' in expected) {
        const present = actual !== undefined && actual !== null;
        if (Boolean(expected.$exists) !== present) return false;
        continue;
      }
      if ('$gt' in expected) {
        if (!(actual instanceof Date) || !(expected.$gt instanceof Date) || actual.getTime() <= expected.$gt.getTime()) return false;
        continue;
      }
      if ('$ne' in expected) {
        if (idOf(actual) === idOf(expected.$ne)) return false;
        continue;
      }
      if ('$in' in expected) {
        if (!expected.$in.map(idOf).includes(idOf(actual))) return false;
        continue;
      }
    }
    if (idOf(actual) !== idOf(expected)) return false;
  }
  return true;
}

jest.mock('../../src/models/Session.model', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(async (query: Record<string, any>) => sessions.find((doc) => matches(doc, query)) || null),
    find: jest.fn((query: Record<string, any>) => {
      const found = sessions.filter((doc) => matches(doc, query));
      const chain: any = Promise.resolve(found);
      chain.sort = () => chain;
      chain.select = () => chain;
      return chain;
    }),
    findOneAndUpdate: jest.fn(async (query: Record<string, any>, update: Record<string, any>) => {
      const doc = sessions.find((item) => matches(item, query));
      if (!doc) return null;
      const previous = { ...doc };
      Object.assign(doc, update.$set || {});
      return previous;
    }),
    create: jest.fn(async (input: Record<string, any>) => {
      const doc: SessionDoc = {
        _id: new mongoose.Types.ObjectId(),
        userId: input.userId,
        familyId: input.familyId,
        refreshTokenHash: input.refreshTokenHash,
        expiresAt: input.expiresAt,
        rotatedAt: input.rotatedAt,
        revokedAt: input.revokedAt,
        authKind: input.authKind || 'main',
      };
      sessions.push(doc);
      return doc;
    }),
    deleteOne: jest.fn(async (query: Record<string, any>) => {
      const index = sessions.findIndex((doc) => matches(doc, query));
      if (index < 0) return { deletedCount: 0 };
      sessions.splice(index, 1);
      return { deletedCount: 1 };
    }),
    deleteMany: jest.fn(async (query: Record<string, any>) => {
      const remaining = sessions.filter((doc) => !matches(doc, query));
      const deletedCount = sessions.length - remaining.length;
      sessions.splice(0, sessions.length, ...remaining);
      return { deletedCount };
    }),
    exists: jest.fn(async (query: Record<string, any>) => sessions.some((doc) => matches(doc, query))),
    updateMany: jest.fn(async (query: Record<string, any>, update: Record<string, any>) => {
      let modifiedCount = 0;
      for (const doc of sessions) {
        if (!matches(doc, query)) continue;
        Object.assign(doc, update.$set || {});
        modifiedCount += 1;
      }
      return { modifiedCount };
    }),
  },
}));

jest.mock('../../src/models/User.model', () => ({
  __esModule: true,
  default: {
    findById: jest.fn(async (id: string) => users.get(idOf(id)) || null),
    findOne: jest.fn(async (query: Record<string, any>) => {
      const email = String(query.email || '').toLowerCase();
      return [...users.values()].find((user) => String(user.email).toLowerCase() === email) || null;
    }),
  },
}));

jest.mock('../../src/models/Organization.model', () => ({
  __esModule: true,
  default: {
    findById: jest.fn(() => ({
      select: () => ({
        lean: async () => null,
      }),
    })),
  },
}));
jest.mock('../../src/models/DriverProfile.model', () => ({ __esModule: true, default: {} }));
jest.mock('../../src/services/email.service', () => ({ __esModule: true, default: {} }));
jest.mock('../../src/services/membership.service', () => ({ __esModule: true, default: {} }));
jest.mock('../../src/services/notification.service', () => ({ __esModule: true, default: {} }));
jest.mock('../../src/services/driverApplication.service', () => ({ findOrCreatePendingDriverRequest: jest.fn() }));
jest.mock('../../src/utils/cache.util', () => ({
  invalidateUserCache: jest.fn(),
  userAuthCache: { delete: jest.fn() },
}));

import authService from '../../src/services/auth.service';
import { suspendLinkedMainAccount } from '../../src/services/offboardMainAccount.service';

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

function makeUser() {
  const user = {
    _id: new mongoose.Types.ObjectId(),
    email: `shared-login-${new mongoose.Types.ObjectId()}@example.test`,
    role: 'employee',
    isActive: true,
    organizationId: undefined,
    organizationRole: 'member',
    save: jest.fn(async function save(this: any) { return this; }),
  };
  users.set(idOf(user._id), user);
  return user;
}

describe('multi-session refresh tokens', () => {
  const originalGrace = process.env.AUTH_REFRESH_GRACE_SECONDS;

  beforeEach(() => {
    sessions.splice(0, sessions.length);
    users.clear();
    delete process.env.AUTH_REFRESH_GRACE_SECONDS;
  });

  afterAll(() => {
    if (originalGrace === undefined) delete process.env.AUTH_REFRESH_GRACE_SECONDS;
    else process.env.AUTH_REFRESH_GRACE_SECONDS = originalGrace;
  });

  it('keeps two concurrent login sessions for the same user valid', async () => {
    const user = makeUser();
    const browserA = await authService.handleOAuthCallback(user as any);
    const browserB = await authService.handleOAuthCallback(user as any);

    expect(browserA.refreshToken).not.toBe(browserB.refreshToken);
    expect(String(browserA.familyId)).not.toBe(String(browserB.familyId));

    const refreshedA = await authService.refreshTokens(browserA.refreshToken);
    const refreshedB = await authService.refreshTokens(browserB.refreshToken);

    expect(refreshedA.refreshToken).toBeTruthy();
    expect(refreshedB.refreshToken).toBeTruthy();
    await expect(authService.refreshTokens(refreshedA.refreshToken)).resolves.toEqual(expect.objectContaining({
      accessToken: expect.any(String),
    }));
    await expect(authService.refreshTokens(refreshedB.refreshToken)).resolves.toEqual(expect.objectContaining({
      accessToken: expect.any(String),
    }));
  });

  it('lets concurrent refreshes of the same token succeed inside the grace window', async () => {
    const user = makeUser();
    const login = await authService.handleOAuthCallback(user as any);

    const [first, second] = await Promise.all([
      authService.refreshTokens(login.refreshToken),
      authService.refreshTokens(login.refreshToken),
    ]);

    expect(first.refreshToken).toBeTruthy();
    expect(second.refreshToken).toBeTruthy();
    await expect(authService.refreshTokens(first.refreshToken)).resolves.toEqual(expect.objectContaining({
      accessToken: expect.any(String),
    }));
    await expect(authService.refreshTokens(second.refreshToken)).resolves.toEqual(expect.objectContaining({
      accessToken: expect.any(String),
    }));
  });

  it('revokes the login family when a rotated token is reused after the grace window', async () => {
    process.env.AUTH_REFRESH_GRACE_SECONDS = '30';
    const user = makeUser();
    const desktop = await authService.handleOAuthCallback(user as any);
    const phone = await authService.handleOAuthCallback(user as any);

    const rotated = await authService.refreshTokens(desktop.refreshToken);
    const original = sessions.find((session) => session.refreshTokenHash === hashToken(desktop.refreshToken));
    expect(original?.rotatedAt).toBeTruthy();
    expect(original!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 80 * 24 * 60 * 60 * 1000);
    original!.rotatedAt = new Date(Date.now() - 31_000);

    await expect(authService.refreshTokens(desktop.refreshToken)).rejects.toMatchObject({
      statusCode: 401,
      message: 'Invalid refresh token',
    });
    await expect(authService.refreshTokens(rotated.refreshToken)).rejects.toMatchObject({
      statusCode: 401,
      message: 'Invalid refresh token',
    });
    await expect(authService.refreshTokens(phone.refreshToken)).resolves.toEqual(expect.objectContaining({
      accessToken: expect.any(String),
    }));
  });

  it('revokes only the logged-out family', async () => {
    const user = makeUser();
    const desktop = await authService.handleOAuthCallback(user as any);
    const phone = await authService.handleOAuthCallback(user as any);

    await authService.logout(desktop.refreshToken);

    await expect(authService.refreshTokens(desktop.refreshToken)).rejects.toMatchObject({
      statusCode: 401,
      message: 'Invalid refresh token',
    });
    await expect(authService.refreshTokens(phone.refreshToken)).resolves.toEqual(expect.objectContaining({
      accessToken: expect.any(String),
    }));
  });

  it('revokes every session when the linked main account is offboarded', async () => {
    const user = makeUser();
    const desktop = await authService.handleOAuthCallback(user as any);
    const phone = await authService.handleOAuthCallback(user as any);

    await expect(suspendLinkedMainAccount({
      email: user.email,
      organizationId: user.organizationId,
    })).resolves.toBe('suspended');

    expect(user.isActive).toBe(false);
    await expect(authService.refreshTokens(desktop.refreshToken)).rejects.toMatchObject({
      statusCode: 401,
      message: 'Invalid refresh token',
    });
    await expect(authService.refreshTokens(phone.refreshToken)).rejects.toMatchObject({
      statusCode: 401,
      message: 'Invalid refresh token',
    });
  });
});
