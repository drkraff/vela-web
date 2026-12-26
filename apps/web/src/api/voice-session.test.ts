import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, getStoredTokens, registerUnauthorizedHandler, setStoredTokens } from "./client";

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

  it.each(["network error", "503"])("keeps the session when a background refresh hits a %s", async failure => {
    fetchMock.mockResolvedValueOnce(unauthorized());
    if (failure === "network error") fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    else fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));

    const poll = api.getQuote("pending-quote", new AbortController().signal);
    await expect(poll).rejects.toBeInstanceOf(Error);
    expect(getStoredTokens()).toEqual(firstSession);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("leaves logout for an expired session to a foreground request", async () => {
    fetchMock.mockImplementation(async () => unauthorized());

    await expect(api.getVoiceStatus("pending-job", new AbortController().signal))
      .rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).not.toHaveBeenCalled();

    await expect(api.getQuote("pending-quote")).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});
