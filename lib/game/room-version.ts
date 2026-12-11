/**
 * Header a client sends with the `updatedAt` of the room it already holds.
 * The room endpoint answers 204 with no body while that is still the room's
 * version, so polling an unchanged room costs one small database lookup.
 */
export const ROOM_VERSION_HEADER = "x-stop-room-version";
