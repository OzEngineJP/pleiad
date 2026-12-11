import Foundation

// The Plus account's display name on the phone (the Swift port of dev.pleiad.app.plus.PlusProfile). The same rules as
// the desktop's web/plus-profile.mjs: a name is trimmed and 1–40 characters (code points); an empty one goes as null,
// which Plus takes as "back to the account's name" and answers with that name.

public enum PlusProfile {
    /// Plus's limit (web/plus-profile.mjs DISPLAY_NAME_MAX).
    public static let DISPLAY_NAME_MAX = 40
    /// PATCH /v1/account/profile — { displayName: "…" } sets, { displayName: null } goes back to the account's name.
    public static let PATH = "/v1/account/profile"

    /// A name we accept and show (trimmed, 1–40 code points), else nil. web/plus-profile.mjs validDisplayName.
    public static func valid(_ value: JSON?) -> String? {
        guard let s = value?.string else { return nil }
        let name = s.trimmingCharacters(in: .whitespacesAndNewlines)
        let n = name.unicodeScalars.count
        return n >= 1 && n <= DISPLAY_NAME_MAX ? name : nil
    }

    /// displayName / displayNameEditable of GET /v1/account.
    public static func of(_ o: JSON) -> (name: String?, editable: Bool) {
        (valid(o["displayName"]), o["displayNameEditable"]?.bool == true)
    }

    /// The request body for what the person typed: empty (or nil) → null (back to the account's name); a name that
    /// isn't valid is refused here as Plus would (400).
    public static func body(_ typed: String?) throws -> JSON {
        let trimmed = (typed ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return .object(["displayName": .null]) }
        guard let name = valid(.string(trimmed)) else { throw PlusApiError(400, "bad_request") }
        return .object(["displayName": .string(name)])
    }

    /// What the page gets: { displayName } (null: none) or { status } — the Plus api's HTTP status, 0 when it could
    /// not be reached. web/plus-profile.mjs mobileProfileActions maps it to the message.
    public static func result(_ run: () throws -> String?) -> JSON {
        do {
            let name: JSON = try run().map { JSON.string($0) } ?? JSON.null
            return .object(["displayName": name])
        } catch let e as PlusApiError {
            return .object(["status": .int(Int64(e.status))])
        } catch {
            return .object(["status": .int(0)])
        }
    }
}
