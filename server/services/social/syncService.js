/**
 * Room playback synchronization math (Pillar 4, FR-402).
 *
 * The room row stores current_position (seconds) at updated_at. The live
 * position is derived, never polled: clients receive { positionMs,
 * serverTimeMs } and correct for their own clock offset, measured with the
 * sync-ping/sync-pong exchange below.
 *
 * Client-side recipe (documented for the web player):
 *   t0 = Date.now(); emit('sync-ping', { clientTime: t0 })
 *   on('sync-pong', ({ clientTime, serverTime })):
 *     t1 = Date.now()
 *     offset = estimateClockOffset(clientTime, serverTime, t1)
 *   truePosition = positionMs + (Date.now() + offset - serverTimeMs)  [if playing]
 *
 * All functions are pure and unit tested.
 *
 * dose-1.65: current_position uses shared toNonNegInt (reject
 * NaN/negative/non-integer) instead of raw parseInt coercion.
 * dose-1.75: import toNonNegInt from streamToken (no commerce dependency).
 * elapsed_ms is NOT routed through toNonNegInt: a negative DB-computed value
 * clamps to 0 instead of being rejected (see estimatePositionMs).
 */

const { toNonNegInt } = require('../../utils/streamToken');

/**
 * Estimated playback position of a room in milliseconds at `nowMs`.
 * Paused rooms sit exactly at current_position; playing rooms advance by the
 * elapsed time since the row was last updated.
 *
 * Preferred elapsed source is `room.elapsed_ms`, computed by Postgres itself
 * (EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - updated_at)) * 1000) — comparing
 * the DB clock against itself is immune to app/DB timezone or clock skew.
 * The wall-clock subtraction is only the fallback for rows fetched without it.
 */
function estimatePositionMs(room, nowMs = Date.now()) {
  const baseSec = toNonNegInt(room.current_position) ?? 0;
  const baseMs = baseSec * 1000;
  if (!room.is_playing) return baseMs;

  if (room.elapsed_ms !== undefined && room.elapsed_ms !== null) {
    // pg returns the bigint as a string. A slightly negative value is a real
    // DB answer (updated_at a few ms ahead of CURRENT_TIMESTAMP, e.g. inside
    // the writing transaction) and clamps to 0, exactly like the wall-clock
    // branch below — it must not discard the DB clock and fall back to the
    // skew-prone wall-clock subtraction. Only non-numeric junk falls through.
    const elapsedDb = Number(room.elapsed_ms);
    if (Number.isFinite(elapsedDb)) return baseMs + Math.max(0, Math.trunc(elapsedDb));
  }

  const updatedAtMs = new Date(room.updated_at).getTime();
  if (Number.isNaN(updatedAtMs)) return baseMs;

  const elapsed = Math.max(0, nowMs - updatedAtMs);
  return baseMs + elapsed;
}

/**
 * NTP-style clock offset from one ping/pong round trip:
 * offset ≈ serverTime - (send + receive) / 2.
 * Positive offset means the server clock is ahead of the client clock.
 */
function estimateClockOffset(clientSendMs, serverTimeMs, clientReceiveMs) {
  const midpoint = (clientSendMs + clientReceiveMs) / 2;
  return serverTimeMs - midpoint;
}

/** Half the round-trip time — the uncertainty of one offset sample. */
function offsetUncertaintyMs(clientSendMs, clientReceiveMs) {
  return Math.max(0, (clientReceiveMs - clientSendMs) / 2);
}

/** The room-state payload sent on join and on demand. */
function buildRoomStatePayload(room, nowMs = Date.now()) {
  return {
    currentSongId: room.current_song_id,
    position: toNonNegInt(room.current_position) ?? 0,
    positionMs: estimatePositionMs(room, nowMs),
    isPlaying: Boolean(room.is_playing),
    serverTimeMs: nowMs,
  };
}

module.exports = {
  estimatePositionMs,
  estimateClockOffset,
  offsetUncertaintyMs,
  buildRoomStatePayload,
};
