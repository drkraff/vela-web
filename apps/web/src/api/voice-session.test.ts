import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, getStoredTokens, registerUnauthorizedHandler, setStoredTokens } from "./client";

const firstSession = { accessToken: "access-first", refreshToken: "refresh-first" };
const nextSession = { accessToken: "access-next", refreshToken: "refresh-next" };
const rotatedSession = { accessToken: "access-rotated", refreshToken: "refresh-rotated" };
const unauthorized = () => new Response(null, { status: 401 });

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}

describe("voice polling authentication", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const onUnauthorized = vi.fn();

  beforeEach(() => {
    const items = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    });
    vi.stubGlobal("fetch", fetchMock);
    setStoredTokens(firstSession.accessToken, firstSession.refreshToken);
    registerUnauthorizedHandler(onUnauthorized);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fetchMock.mockReset();
    onUnauthorized.mockReset();
    registerUnauthorizedHandler(() => {});
    vi.unstubAllGlobals();
  });

  it("does not start a refresh for a cancelled request that returns a late 401", async () => {
    const response = deferredResponse();
    const controller = new AbortController();
    fetchMock.mockReturnValueOnce(response.promise).mockResolvedValueOnce(unauthorized());

    const poll = api.getVoiceStatus("old-job", controller.signal);
    controller.abort();
    response.resolve(unauthorized());

    await expect(poll).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getStoredTokens()).toEqual(firstSession);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("does not send a request with an already cancelled signal", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(api.getVoiceStatus("old-job", controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not use the new session credentials for an old poll's delayed 401", async () => {
    const response = deferredResponse();
    fetchMock.mockReturnValueOnce(response.promise).mockResolvedValueOnce(unauthorized());

    const poll = api.getVoiceStatus("old-job", new AbortController().signal);
    setStoredTokens(nextSession.accessToken, nextSession.refreshToken);
    response.resolve(unauthorized());

    await expect(poll).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getStoredTokens()).toEqual(nextSession);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it.each([
    ["succeeds", () => Response.json(rotatedSession)],
    ["fails", unauthorized],
  ] as const)("ignores an old refresh that %s after another sign-in", async (_, finishRefresh) => {
    const refresh = deferredResponse();
    fetchMock.mockResolvedValueOnce(unauthorized()).mockReturnValueOnce(refresh.promise);

    const poll = api.getVoiceDraft("old-quote", new AbortController().signal);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    setStoredTokens(nextSession.accessToken, nextSession.refreshToken);
    refresh.resolve(finishRefresh());

    await expect(poll).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getStoredTokens()).toEqual(nextSession);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("does not invoke foreground logout when the session changes during a failed refresh", async () => {
    const refresh = deferredResponse();
    fetchMock.mockResolvedValueOnce(unauthorized()).mockReturnValueOnce(refresh.promise);

    const foreground = api.listQuotes();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    setStoredTokens(nextSession.accessToken, nextSession.refreshToken);
    refresh.resolve(unauthorized());

    await expect(foreground).rejects.toMatchObject({ name: "AbortError" });
    expect(getStoredTokens()).toEqual(nextSession);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("allows a new session to refresh while an older session refresh is pending", async () => {
    const oldRefresh = deferredResponse();
    fetchMock.mockResolvedValueOnce(unauthorized()).mockReturnValueOnce(oldRefresh.promise);

    const oldPoll = api.getVoiceStatus("old-job", new AbortController().signal);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    setStoredTokens(nextSession.accessToken, nextSession.refreshToken);
    fetchMock.mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(Response.json(rotatedSession))
      .mockResolvedValueOnce(Response.json({ quotes: [] }));

    const newRequest = api.listQuotes();
    const settled = Promise.allSettled([oldPoll, newRequest]);
    try {
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5), { timeout: 300 });
    } finally {
      oldRefresh.resolve(unauthorized());
      await settled;
    }

    await expect(newRequest).resolves.toEqual({ quotes: [] });
    await expect(oldPoll).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenNthCalledWith(4, "/auth/refresh", expect.objectContaining({
      body: JSON.stringify({ refreshToken: nextSession.refreshToken }),
    }));
    expect(getStoredTokens()).toEqual(rotatedSession);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("stops awaiting a cancelled poll while a shared refresh completes for a foreground request", async () => {
    const refresh = deferredResponse();
    const controller = new AbortController();
    fetchMock.mockResolvedValueOnce(unauthorized()).mockReturnValueOnce(refresh.promise)
      .mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(Response.json({ quotes: [] }));

    const poll = api.getVoiceStatus("old-job", controller.signal);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const foreground = api.listQuotes();
    const onPollFinished = vi.fn();
    const settled = Promise.allSettled([poll.then(onPollFinished, onPollFinished), foreground]);
    controller.abort();
    try {
      await vi.waitFor(() => expect(onPollFinished).toHaveBeenCalledWith(
        expect.objectContaining({ name: "AbortError" }),
      ), { timeout: 300 });
    } finally {
      refresh.resolve(Response.json(rotatedSession));
      await settled;
    }

    await expect(foreground).resolves.toEqual({ quotes: [] });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[3][1]?.headers).toBeInstanceOf(Headers);
    expect((fetchMock.mock.calls[3][1]?.headers as Headers).get("Authorization"))
      .toBe(`Bearer ${rotatedSession.accessToken}`);
    expect(getStoredTokens()).toEqual(rotatedSession);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("retries a delayed 401 with the already-rotated access token", async () => {
    const response = deferredResponse();
    fetchMock.mockReturnValueOnce(response.promise)
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(Response.json(rotatedSession))
      .mockResolvedValueOnce(Response.json({ quotes: [] }))
      .mockResolvedValueOnce(Response.json({ status: "processing" }));

    const poll = api.getVoiceStatus("pending-job", new AbortController().signal);
    await expect(api.listQuotes()).resolves.toEqual({ quotes: [] });
    response.resolve(unauthorized());

    await expect(poll).resolves.toEqual({ status: "processing" });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(fetchMock.mock.calls[4][0]).toBe("/voice/status/pending-job");
    expect((fetchMock.mock.calls[4][1]?.headers as Headers).get("Authorization"))
      .toBe(`Bearer ${rotatedSession.accessToken}`);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("drops a retried poll response that finishes after another sign-in", async () => {
    const retry = deferredResponse();
    fetchMock.mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(Response.json(rotatedSession))
      .mockReturnValueOnce(retry.promise);

    const poll = api.getVoiceStatus("old-job", new AbortController().signal);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    setStoredTokens(nextSession.accessToken, nextSession.refreshToken);
    retry.resolve(Response.json({ status: "processing" }));

    await expect(poll).rejects.toMatchObject({ name: "AbortError" });
    expect(getStoredTokens()).toEqual(nextSession);
  });

  it("drops a foreground success that finishes after another sign-in", async () => {
    const response = deferredResponse();
    fetchMock.mockReturnValueOnce(response.promise);

    const request = api.listQuotes();
    setStoredTokens(nextSession.accessToken, nextSession.refreshToken);
    response.resolve(Response.json({ quotes: [] }));

    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(getStoredTokens()).toEqual(nextSession);
  });

  it.each(["network error", 503, 429] as const)("recovers from a temporary refresh failure (%s)", async failure => {
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    fetchMock.mockResolvedValueOnce(unauthorized());
    if (failure === "network error") fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    else fetchMock.mockResolvedValueOnce(new Response(null, { status: failure }));

    const request = api.listQuotes();
    await expect(request).rejects.toBeInstanceOf(ApiError);
    await expect(request).rejects.toMatchObject({ status: failure === "network error" ? 503 : failure });
    expect(getStoredTokens()).toEqual(firstSession);
    expect(onUnauthorized).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(Response.json({ status: "processing" }))
      .mockResolvedValueOnce(unauthorized());
    await expect(api.getVoiceStatus("pending-job")).resolves.toEqual({ status: "processing" });
    await expect(api.getQuote("pending-quote")).rejects.toBeInstanceOf(ApiError);
    expect(fetchMock.mock.calls.filter(([path]) => path === "/auth/refresh")).toHaveLength(1);
    now.mockReturnValue(1_001);
    fetchMock.mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(Response.json(rotatedSession))
      .mockResolvedValueOnce(Response.json({ quotes: [] }));
    await expect(api.listQuotes()).resolves.toEqual({ quotes: [] });
    expect(getStoredTokens()).toEqual(rotatedSession);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("honors the auth endpoint's retry window for a rate-limited refresh", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    fetchMock.mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "60" } }));

    await expect(api.getVoiceStatus("pending-job")).rejects.toMatchObject({ status: 429 });
    now.mockReturnValue(59_999);
    fetchMock.mockResolvedValueOnce(unauthorized());
    await expect(api.listQuotes()).rejects.toMatchObject({ status: 429 });
    expect(fetchMock.mock.calls.filter(([path]) => path === "/auth/refresh")).toHaveLength(1);

    now.mockReturnValue(60_000);
    fetchMock.mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(Response.json(rotatedSession))
      .mockResolvedValueOnce(Response.json({ quotes: [] }));
    await expect(api.listQuotes()).resolves.toEqual({ quotes: [] });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("reserves sign-in capacity during a sustained refresh outage", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    fetchMock.mockImplementation(async url => url === "/auth/refresh"
      ? new Response(null, { status: 429 })
      : unauthorized());

    for (const time of [0, 1_001, 6_002]) {
      now.mockReturnValue(time);
      await expect(api.getVoiceStatus("pending-job")).rejects.toMatchObject({ status: 429 });
    }

    now.mockReturnValue(600_000);
    await expect(api.getVoiceStatus("pending-job")).rejects.toMatchObject({ status: 429 });
    expect(fetchMock.mock.calls.filter(([path]) => path === "/auth/refresh")).toHaveLength(3);
    expect(getStoredTokens()).toEqual(firstSession);
    expect(onUnauthorized).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(Response.json(nextSession));
    await expect(api.login({ email: "user@example.test", password: "test-password" }))
      .resolves.toEqual(nextSession);
    expect(fetchMock).toHaveBeenLastCalledWith("/auth/login", expect.anything());
  });

  it.each([
    ["background", () => api.getVoiceStatus("pending-job", new AbortController().signal)],
    ["foreground", () => api.listQuotes()],
  ] as const)("rejects an expired session once when detected in the %s", async (_, request) => {
    fetchMock.mockImplementation(async () => unauthorized());

    await expect(request()).rejects.toMatchObject({ status: 401 });
    await expect(api.getQuote("pending-quote")).rejects.toMatchObject({ status: 401 });
    await expect(api.getVoiceStatus("pending-job")).rejects.toMatchObject({ status: 401 });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("rejects a session once when concurrent requests share a rejected refresh", async () => {
    const refresh = deferredResponse();
    fetchMock.mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(unauthorized())
      .mockReturnValueOnce(refresh.promise);

    const requests = Promise.allSettled([api.getVoiceStatus("pending-job"), api.listQuotes()]);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    refresh.resolve(unauthorized());

    await expect(requests).resolves.toEqual([
      expect.objectContaining({ status: "rejected", reason: expect.objectContaining({ status: 401 }) }),
      expect.objectContaining({ status: "rejected", reason: expect.objectContaining({ status: 401 }) }),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("stops presenting a refresh token when rotation was lost and the token is now rejected", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    fetchMock.mockResolvedValueOnce(unauthorized())
      .mockRejectedValueOnce(new TypeError("Connection closed"));

    await expect(api.getVoiceStatus("pending-job")).rejects.toMatchObject({ status: 503 });
    expect(getStoredTokens()).toEqual(firstSession);
    expect(onUnauthorized).not.toHaveBeenCalled();

    now.mockReturnValue(1_001);
    fetchMock.mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(unauthorized());
    await expect(api.listQuotes()).rejects.toMatchObject({ status: 401 });
    now.mockReturnValue(60_000);
    await expect(api.getVoiceStatus("pending-job")).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a malformed success", () => Response.json({ accessToken: rotatedSession.accessToken }), 503],
    ["a 500", () => new Response(null, { status: 500 }), 500],
    ["a 502", () => new Response(null, { status: 502 }), 502],
    ["a 503", () => new Response(null, { status: 503 }), 503],
    ["a 504", () => new Response(null, { status: 504 }), 504],
  ] as const)("does not resend a possibly rotated token after %s and a restart outside the reuse window", async (_, response, status) => {
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    fetchMock.mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(response());

    await expect(api.getVoiceStatus("pending-job")).rejects.toMatchObject({ status });
    expect(getStoredTokens()).toEqual(firstSession);
    expect(onUnauthorized).not.toHaveBeenCalled();

    now.mockReturnValue(26_000);
    vi.resetModules();
    const restarted = await import("./client");
    restarted.registerUnauthorizedHandler(onUnauthorized);
    fetchMock.mockResolvedValueOnce(unauthorized());

    await expect(restarted.api.getVoiceStatus("pending-job")).rejects.toMatchObject({ status: 401 });
    expect(fetchMock.mock.calls.filter(([path]) => path === "/auth/refresh")).toHaveLength(1);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it.each(["cancelled", "another tab rotated"] as const)("drops a queued refresh if %s while waiting for the lock", async change => {
    let releaseLock!: () => void;
    const lockHeld = new Promise<void>(resolve => { releaseLock = resolve; });
    const requestLock = vi.fn(async (_name: string, rotate: () => Promise<void>) => {
      await lockHeld;
      await rotate();
    });
    vi.stubGlobal("navigator", { locks: { request: requestLock } });
    fetchMock.mockResolvedValueOnce(unauthorized());

    const controller = new AbortController();
    const poll = api.getVoiceStatus("old-job", controller.signal);
    const rejected = expect(poll).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(requestLock).toHaveBeenCalledTimes(1));
    if (change === "cancelled") {
      controller.abort();
    } else {
      localStorage.setItem("vela_access_token", rotatedSession.accessToken);
      localStorage.setItem("vela_refresh_token", rotatedSession.refreshToken);
    }
    releaseLock();

    await rejected;
    await expect(requestLock.mock.results[0].value).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getStoredTokens()).toEqual(change === "cancelled" ? firstSession : rotatedSession);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("rejects the session when a request still gets 401 after refresh", async () => {
    fetchMock.mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(Response.json(rotatedSession))
      .mockResolvedValueOnce(unauthorized());

    await expect(api.getVoiceStatus("pending-job")).rejects.toMatchObject({ status: 401 });
    await expect(api.listQuotes()).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, null, "job-before-retry"])("uploads with previous job %s and the caller's signal", async previousJobId => {
    const controller = new AbortController();
    fetchMock.mockResolvedValueOnce(Response.json({ quoteId: "test-quote", jobId: "test-job" }));

    await expect(api.uploadVoice(new Blob(["test"]), "audio/webm", { previousJobId }, controller.signal))
      .resolves.toEqual({ quoteId: "test-quote", jobId: "test-job" });

    const [path, request] = fetchMock.mock.calls[0];
    expect(path).toBe("/voice/upload");
    expect(request?.signal).toBe(controller.signal);
    expect((request?.body as FormData).get("previousJobId")).toBe(previousJobId ?? "");
  });
});
