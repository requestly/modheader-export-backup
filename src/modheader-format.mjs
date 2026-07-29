/**
 * Port of ModHeader 7.0.18's own export logic.
 *
 * Source: the extension's `assets/profile-hook-*.js`, function `exportProfileHook`
 * (referenced through `exportProfile` -> `RP` -> `L.exportProfileHook`). The export
 * dialog serialises with:
 *
 *     JSON.stringify(await Promise.all(profiles.map(p => exportProfile(p, { keepStyles }))))
 *
 * i.e. the file is a bare JSON array of profiles - which is exactly what Requestly's
 * /import-from-modheader parser (parseRulesFromModheader) expects.
 */

/** Header-ish list fields, in the extension's own order. */
export const CONTENT_FIELDS = [
  "headers",
  "respHeaders",
  "urlReplacements",
  "cookieHeaders",
  "setCookieHeaders",
  "cspHeaders",
  // pushed only when manifest_version === 3, which is true for every build that
  // can still be installed today.
  "reqCookieAppend",
];

/** Filter list fields, in the extension's own order. */
export const FILTER_FIELDS = [
  "urlFilters",
  "initiatorDomainFilters",
  "excludeUrlFilters",
  "resourceFilters",
  "tabFilters",
  "tabGroupFilters",
  "windowFilters",
  "timeFilters",
  "excludeRequestDomainFilters",
  "requestMethodFilters",
];

export const LIST_FIELDS = [...CONTENT_FIELDS, ...FILTER_FIELDS];

/** Current profile schema version (`ei` in the extension). */
export const PROFILE_VERSION = 2;

/** `br` - per-header append modes. OVERRIDE is literally `undefined`. */
const APPEND_MODE = { OVERRIDE: undefined, APPEND: "append", COMMA_SEPARATED_APPEND: "comma" };

/** `hr` - the v1 `filters[].type` discriminator. */
const FILTER_TYPE = { URLS: "urls", EXCLUDE_URLS: "excludeUrls", RESOURCE_TYPES: "types" };

/** `sr()` - a blank header row. */
const emptyHeader = () => ({ enabled: true, name: "", value: "", comment: "" });

/** `ct()` - the one-character badge label. */
const shortTitleOf = (value) => {
  const text = String(value);
  return text.length > 0 ? text[text.length - 1] : "0";
};

/** `nt()` / `at()` - defaults for a profile with no styling stored yet. */
const defaultTextColor = () => "#ffffff";
const randomBackgroundColor = () => {
  // hslToHex(random hue, random saturation, 0.1 + random * 0.45)
  const h = Math.random();
  const s = Math.random();
  const l = 0.1 + Math.random() * 0.45;
  const hue = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  let r, g, b;
  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue(p, q, h + 1 / 3);
    g = hue(p, q, h);
    b = hue(p, q, h - 1 / 3);
  }
  const byte = (v) => Math.round(v * 255).toString(16).padStart(2, "0");
  return `#${byte(r)}${byte(g)}${byte(b)}`;
};

/**
 * Port of `upgradeProfile` (`PO`): rewrites a pre-v2 profile in place.
 *
 * v1 stored one `appendMode` / `sendEmptyHeader` for the whole profile and a
 * single tagged `filters` array; v2 moves those onto individual headers and
 * splits filters into per-kind lists. Requestly's importer only understands the
 * v2 shape, so profiles that were last touched by an old ModHeader have to go
 * through this before they mean anything.
 */
function upgradeProfile(profile, index) {
  profile.version = PROFILE_VERSION;
  if (profile.hideComment === undefined) profile.hideComment = true;
  if (!profile.title) profile.title = "Profile " + (index + 1);
  if (!profile.shortTitle) profile.shortTitle = shortTitleOf(index + 1);
  if (!Array.isArray(profile.headers)) profile.headers = [emptyHeader()];
  if (!Array.isArray(profile.respHeaders)) profile.respHeaders = [];
  if (!Array.isArray(profile.cookieHeaders)) profile.cookieHeaders = [];
  if (!Array.isArray(profile.setCookieHeaders)) profile.setCookieHeaders = [];
  if (!Array.isArray(profile.cspHeaders)) profile.cspHeaders = [];
  if (!Array.isArray(profile.urlReplacements)) profile.urlReplacements = [];

  let appendMode = APPEND_MODE.OVERRIDE;
  if (profile.appendMode === "comma") appendMode = APPEND_MODE.COMMA_SEPARATED_APPEND;
  else if (profile.appendMode === "true" || profile.appendMode === true) appendMode = APPEND_MODE.APPEND;
  delete profile.appendMode;

  const allHeaders = [...profile.headers, ...profile.respHeaders];
  for (const header of allHeaders) header.appendMode = appendMode;
  if (profile.sendEmptyHeader) {
    for (const header of allHeaders) header.sendEmptyHeader = true;
  }
  delete profile.sendEmptyHeader;

  profile.urlFilters = [];
  profile.initiatorDomainFilters = [];
  profile.excludeUrlFilters = [];
  profile.resourceFilters = [];
  profile.tabFilters = [];
  profile.tabGroupFilters = [];
  profile.windowFilters = [];
  profile.timeFilters = [];

  for (const filter of profile.filters || []) {
    const type = filter.type;
    delete filter.type;
    if (!filter.comment) filter.comment = "";
    switch (type) {
      case FILTER_TYPE.URLS:
        delete filter.resourceType;
        profile.urlFilters.push(filter);
        break;
      case FILTER_TYPE.EXCLUDE_URLS:
        delete filter.resourceType;
        profile.excludeUrlFilters.push(filter);
        break;
      case FILTER_TYPE.RESOURCE_TYPES:
        if (!filter.resourceType) filter.resourceType = [];
        delete filter.urlRegex;
        profile.resourceFilters.push(filter);
        break;
    }
  }
  delete profile.filters;

  if (!profile.backgroundColor) profile.backgroundColor = randomBackgroundColor();
  if (!profile.textColor) profile.textColor = defaultTextColor();
}

/**
 * Port of `fixProfile` (`SO`), which ModHeader runs on everything it loads out of
 * storage. Reading the raw store skips that pass, so we have to do it ourselves.
 */
export function fixProfile(storedProfile, index) {
  const profile = structuredClone(storedProfile);

  if (!profile.version) upgradeProfile(profile, index);
  if (profile.hideComment === undefined) profile.hideComment = true;
  if (!profile.backgroundColor) profile.backgroundColor = randomBackgroundColor();
  if (!profile.textColor) profile.textColor = defaultTextColor();
  if (!profile.shortTitle) profile.shortTitle = shortTitleOf(profile.title);

  for (const field of LIST_FIELDS) {
    if (profile[field] === undefined || !Array.isArray(profile[field])) {
      profile[field] = [];
    } else {
      for (const item of profile[field]) {
        if (item.comment === undefined) item.comment = "";
      }
    }
  }

  return profile;
}

/** Fields ModHeader strips because they only mean something to the installed copy. */
const LOCAL_ONLY_FIELDS = [
  "profileId",
  "liveProfileUrl",
  "liveProfileStatus",
  "liveProfileLastSyncTimestamp",
];

/**
 * Turn a stored profile into the object ModHeader writes to its export file.
 * Key order is preserved from the stored object, so output is byte-identical to
 * the extension's own download for the same data.
 */
export function exportProfile(storedProfile, { keepStyles = false } = {}) {
  const profile = structuredClone(storedProfile);

  for (const field of LOCAL_ONLY_FIELDS) {
    delete profile[field];
  }
  if (profile.hideComment) {
    delete profile.hideComment;
  }
  if (!keepStyles) {
    delete profile.backgroundColor;
    delete profile.textColor;
  }

  for (const field of LIST_FIELDS) {
    if (!profile[field] || profile[field].length === 0) {
      delete profile[field];
    } else {
      for (const item of profile[field]) {
        if (!item.comment) {
          delete item.comment;
        }
      }
    }

    const autocompleteField = `${field}Autocomplete`;
    const autocomplete = profile[autocompleteField];
    if (
      autocomplete &&
      autocomplete.autocompleteName.length === 0 &&
      autocomplete.autocompleteValue.length === 0
    ) {
      delete profile[autocompleteField];
    }
  }

  return profile;
}

/**
 * The whole export file: a bare array, exactly as the extension serialises it.
 * Each profile goes through the same fix/upgrade pass the extension applies at
 * load time before the export transform runs.
 */
export function exportProfiles(storedProfiles, options) {
  return storedProfiles.map((profile, index) => exportProfile(fixProfile(profile, index), options));
}


/** Heuristic used to recognise a ModHeader storage DB without relying on the extension id. */
export function looksLikeModHeaderProfiles(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (profile) =>
        profile &&
        typeof profile === "object" &&
        typeof profile.title === "string" &&
        LIST_FIELDS.some((field) => Array.isArray(profile[field]))
    )
  );
}
