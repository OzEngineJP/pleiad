import Foundation

// The Plus account's profile image on the phone (the Swift port of dev.pleiad.app.plus.PlusAvatar). The same rules as
// the desktop's core/plus/avatar.mjs: the page crops and encodes (256×256 WebP, else JPEG, at most 100 KB) and hands
// the bytes over as base64; here we only check the shape and the size before the bytes go to Plus. Reading gives a
// data: URL the page shows as it is.

public enum PlusAvatar {
    /// Plus's limit (services/api/src/avatar.mjs AVATAR_MAX_BYTES; core/plus/avatar.mjs).
    public static let MAX_BYTES = 100 * 1024
    private static let MAX_SAFE: Int64 = 9007199254740991
    private static let PNG: [UInt8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

    /// avatarVersion of GET /v1/account, read like web/plus-avatar.mjs avatarVersionOf.
    /// Absent or not a positive integer → not known (an older Plus: the page keeps the initial and offers nothing);
    /// null → known, no image.
    public static func versionOf(_ o: JSON) -> (known: Bool, version: Int64?) {
        guard let v = o["avatarVersion"] else { return (false, nil) }
        switch v {
        case .null: return (true, nil)
        case .int(let n) where n >= 1 && n <= MAX_SAFE: return (true, n)
        default: return (false, nil)
        }
    }

    /// The response's avatarVersion (PUT / POST google / DELETE): a positive integer, else nil (no image).
    public static func savedVersion(_ o: JSON) -> Int64? { versionOf(o).version }

    /// The image's type from its first bytes (WebP, JPEG, PNG; anything else nil). core/plus/avatar.mjs avatarType.
    public static func type(_ d: Data) -> String? {
        let b = [UInt8](d.prefix(12))
        if b.count < 12 { return nil }
        if b[0..<4] == [0x52, 0x49, 0x46, 0x46] && b[8..<12] == [0x57, 0x45, 0x42, 0x50] { return "image/webp" }
        if b[0] == 0xff && b[1] == 0xd8 && b[2] == 0xff { return "image/jpeg" }
        if Array(b[0..<8]) == PNG { return "image/png" }
        return nil
    }

    /// The page's base64 image as bytes, or nil when it can't be sent (too large, not base64, not an image).
    public static func bytes(_ base64: String?) -> Data? {
        guard let base64, base64.utf8.count <= (MAX_BYTES + 2) / 3 * 4,
              base64.range(of: "^[A-Za-z0-9+/]*={0,2}$", options: .regularExpression) != nil,
              let d = Data(base64Encoded: base64), !d.isEmpty, d.count <= MAX_BYTES, type(d) != nil else { return nil }
        return d
    }

    public static func validUid(_ uid: String?) -> Bool {
        guard let uid else { return false }
        return uid.range(of: "^[A-Za-z0-9_-]{1,128}$", options: .regularExpression) != nil
    }

    /// GET /v1/avatars/{uid}?v= — the path to read uid's image at version.
    public static func path(_ uid: String, _ version: Int64) -> String { "/v1/avatars/\(uid)?v=\(version)" }

    /// What the page gets for a change / copy / removal: { avatarVersion } (null: no image) or { status } — the Plus
    /// api's HTTP status, 0 when it could not be reached. web/plus-avatar.mjs avatarFailure maps it to the message.
    public static func result(_ run: () throws -> Int64?) -> JSON {
        do {
            let version: JSON = try run().map { JSON.int($0) } ?? JSON.null
            return .object(["avatarVersion": version])
        } catch let e as PlusApiError {
            return .object(["status": .int(Int64(e.status))])
        } catch {
            return .object(["status": .int(0)])
        }
    }

    /// What the page shows: a data: URL, or nil when the bytes aren't an image we accept.
    public static func dataUrl(_ d: Data) -> String? {
        guard let t = type(d), d.count <= MAX_BYTES else { return nil }
        return "data:\(t);base64,\(d.base64EncodedString())"
    }
}
