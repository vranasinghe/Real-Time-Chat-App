# UPG-02 — Recommendation API Contract

- **Phase:** `UPG-02 — Intelligent Reciprocal Recommendation Engine`
- **Primary Endpoint (Extended):** `GET /api/profiles/discovery` ([backend/profiles.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/profiles.js))
- **Secondary Endpoint (Aligned Scoring):** `GET /api/profiles/likes-you` ([backend/profiles.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/profiles.js))
- **Authentication & Authorization Tier:** `eligible` (`authenticateToken` + `eligibility.requireEligible`)

No duplicate discovery backend was created. Both web and native clients consume the same endpoint, preserving 100% backward compatibility with existing clients.

---

## 1. `GET /api/profiles/discovery`

### 1.1 Query Parameters

| Parameter | Type | Default | Constraints & Behavior |
| --- | --- | --- | --- |
| `limit` | integer | `20` | Clamped to `[1, 50]`. |
| `cursor` | string (base64url) | `null` | Opaque pagination cursor returned in `next_cursor` / `X-Next-Cursor`. Validated against `RECOMMENDATION_VERSION`, finite `rank_score`, integer `compatibility_score`, timestamp, and `id`. Invalid cursors return `400 invalid_cursor`. |
| `paginate` | `"1"` \| `"true"` | omitted (`false`) | When `"1"` or `"true"`, returns the paginated envelope `{ items, next_cursor, has_more, recommendation_version }`. When omitted, returns a bare JSON array `Profile[]` for backward compatibility. |
| `min_age` | integer (`18`–`99`) | saved `user_preferences.min_age` | Overrides saved filter for this request (`""` clears override). |
| `max_age` | integer (`18`–`99`) | saved `user_preferences.max_age` | Must be `>= min_age`. |
| `city` | string (`<= 80` chars) | saved `user_preferences.city` | Case-insensitive exact city filter (`lower(p.city) = lower($6)`). |
| `language` | enum (`si`,`ta`,`en`,`hi`,`fr`,`es`,`ar`) | saved `user_preferences.language` | Membership check (`$7 = ANY(p.languages)`). |
| `relationship_intention` | enum (`long_term`,`short_term`,`friendship`,`figuring_out`) | saved `user_preferences.relationship_intention` | Exact match filter. |

*(For demo accounts, saved `user_preferences` are ignored unless explicitly passed as query params so demo personas stay isolated and predictable.)*

### 1.2 Response Headers (Set on Both Array and Envelope Modes)

| Header | Example | Description |
| --- | --- | --- |
| `X-Recommendation-Version` | `content-v1` | Scoring version used to compute scores and cursor format. |
| `X-Has-More` | `"true"` / `"false"` | Whether additional ranked candidates exist after this page. |
| `X-Next-Cursor` | `eyJ2IjoiY29udGVudC12MSIs...` | Present only when `has_more === true`. Pass as `?cursor=...` to fetch the next page. |

### 1.3 Response Body

#### Paginated Mode (`?paginate=1` or `?paginate=true`) — `200 OK`

```json
{
  "items": [
    {
      "id": "uuid-or-id",
      "name": "Ivy",
      "gender": "female",
      "looking_for": "male",
      "bio": "Weekend photographer and coffee enthusiast.",
      "height_cm": 168,
      "interests": ["Photography", "Hiking", "Coffee", "Travel"],
      "photos": ["/public/profiles/ivy.png"],
      "is_online": false,
      "age": 27,
      "city": "Colombo",
      "languages": ["en", "si"],
      "relationship_intention": "long_term",
      "public_keys": [],
      "match_percent": 94,
      "compatibility_score": 94,
      "shared_interests": ["Photography", "Hiking", "Coffee"],
      "recommendation_reasons": [
        "You share interests in photography, hiking, and coffee",
        "You're both looking for a long-term relationship",
        "You share preferred languages (English and Sinhala)"
      ],
      "recommendation_version": "content-v1"
    }
  ],
  "next_cursor": "eyJ2IjoiY29udGVudC12MSIsInMiOjAuOTQsImMiOjk0LCJ0IjoiMjAyNi0xMi0yOFQxMDowMDowMC4wMDBaIiwiaWQiOiJ1dWlkIn0",
  "has_more": true,
  "recommendation_version": "content-v1"
}
```

#### Backward-Compatible Default Mode (no `paginate` param) — `200 OK`

Returns `items` directly as a top-level JSON array (`Profile[]`), with pagination metadata available in `X-Next-Cursor`, `X-Has-More`, and `X-Recommendation-Version`.

### 1.4 Field Definitions (New & Preserved)

| Field | Type | Range / Notes |
| --- | --- | --- |
| `compatibility_score` | `number` (integer) | Bounded `[0, 100]`. Heuristic reciprocal alignment score (not a probability). |
| `match_percent` | `number` (integer) | Equal to `compatibility_score` for seamless backward compatibility with older clients. |
| `shared_interests` | `string[]` | Up to 5 normalized interests shared by viewer and candidate. |
| `recommendation_reasons` | `string[]` | 1 to 3 truthful, privacy-preserving explanation strings built strictly from mutually visible fields. |
| `recommendation_version` | `string` | `"content-v1"`. |

### 1.5 Error Responses

| HTTP Status | Error Code | Condition |
| :---: | --- | --- |
| `400` | `invalid_cursor` | Malformed, non-base64url, version-mismatched, or structurally invalid `cursor`. |
| `400` | `invalid_preferences` | Out-of-range age (`<18` or `>99`), `min_age > max_age`, invalid city, unknown language, or unknown relationship intention. |
| `401` | — | Missing, invalid, or revoked session token/cookie. |
| `403` | `not_eligible` / `policy_reacceptance_required` | Viewer is not eligible (unverified email where required, incomplete profile, suspended/banned, deactivated, or outdated policy consent). |
| `404` | — | Viewer profile record not found. |

---

## 2. `GET /api/profiles/likes-you`

Returns an array of public `Profile` objects (`200 OK`) for eligible members who sent `like` or `super` to the authenticated viewer and have not yet been swiped on by the viewer.

- Uses the same `scoreCandidate(..., { includeDiversity: false })` reciprocal engine so `compatibility_score`, `match_percent`, `shared_interests`, `recommendation_reasons`, and `recommendation_version` are consistent across Discovery, Explore, and Likes You.
- Ordered by incoming swipe recency (`s.created_at DESC`, `LIMIT 100`).

---

## 3. Privacy & Non-Disclosure Contract (`toPublicProfile` Whitelist)

Every profile returned by `/api/profiles/discovery` and `/api/profiles/likes-you` passes through `toPublicProfile()` ([backend/profiles.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/profiles.js#L20-L38)).

**Guaranteed NEVER disclosed for another member:**
- `preferences`, `cand_pref_min_age`, `cand_pref_max_age`, `cand_pref_city`, `cand_pref_language`, `cand_pref_intention` (the other member's private preference settings).
- `birthdate` (only computed integer `age` is returned).
- `email`, `password_hash`, `token_version`, `status`, `is_demo`, `email_verified_at`, `privacy_settings`, `lat`, `lng`.
- `city` (and any city-based explanation in `recommendation_reasons`) whenever `candidate.privacy_settings.show_city === false`.
- `is_online` (forced `false`, and online ranking bonus disabled) whenever `candidate.privacy_settings.show_online_status === false`.
- Candidates with `privacy_settings.discoverable === false` are excluded in SQL.
