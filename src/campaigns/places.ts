/**
 * Google Places API (New) client for campaign discovery.
 * https://developers.google.com/maps/documentation/places/web-service/text-search
 *
 * Cost control: Text Search asks only for the fields needed to filter and score a
 * candidate. Reviews, hours and photos (a pricier Place Details call) are fetched
 * only for candidates that can still qualify.
 */
import type { Fetch } from "../leads/finder.js";
import type { UsageEvent } from "./usage.js";

export interface LatLng {
  lat: number;
  lng: number;
}

export interface PlaceSummary {
  id: string;
  name: string;
  address: string | null;
  location: LatLng | null;
  phone: string | null;
  website: string | null;
  mapsUrl: string | null;
  rating: number | null;
  reviewCount: number | null;
  businessStatus: string | null;
  primaryType: string | null;
  types: string[];
}

export interface PlaceReview {
  authorName: string;
  firstName: string;
  rating: number | null;
  text: string;
  publishTime: string | null;
  relativeTime: string | null;
  authorUri: string | null;
}

export interface PlacePhoto {
  /** Resource name: places/{id}/photos/{ref}. */
  name: string;
  widthPx: number | null;
  heightPx: number | null;
  attributions: { displayName: string; uri: string | null }[];
}

export interface PlaceDetails {
  id: string;
  hours: string[];
  reviews: PlaceReview[];
  photos: PlacePhoto[];
  editorialSummary: string | null;
}

export class PlacesError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "PlacesError";
  }
}

const BASE = "https://places.googleapis.com/v1";

const SEARCH_FIELDS = [
  "places.id", "places.displayName", "places.formattedAddress", "places.location", "places.nationalPhoneNumber",
  "places.internationalPhoneNumber", "places.websiteUri", "places.googleMapsUri", "places.rating", "places.userRatingCount",
  "places.businessStatus", "places.primaryType", "places.types", "nextPageToken",
].join(",");

const DETAIL_FIELDS = ["id", "regularOpeningHours", "reviews", "photos", "editorialSummary"].join(",");

export interface PlacesClientOptions {
  apiKey: string;
  fetchImpl?: Fetch;
  prices: { textSearch: number; details: number; photo: number };
  onUsage?: (e: UsageEvent) => void;
}

/** Which campaign/lead a call is for, so its cost is attributed correctly. */
export interface UsageContext {
  campaignId?: number | null;
  leadId?: number | null;
}

export class PlacesClient {
  private fetchImpl: Fetch;

  constructor(private opts: PlacesClientOptions) {
    if (!opts.apiKey) throw new PlacesError("GOOGLE_PLACES_API_KEY is not set", 0);
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async request<T>(url: string, init: RequestInit, fieldMask: string): Promise<T> {
    const res = await this.fetchImpl(url, {
      ...init,
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": this.opts.apiKey, "X-Goog-FieldMask": fieldMask, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 300);
      try {
        msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? msg;
      } catch {
        /* not JSON */
      }
      throw new PlacesError(`Google Places ${res.status}: ${msg}`, res.status);
    }
    return JSON.parse(text) as T;
  }

  /** One page (≤ 20 results) of a text search, biased to a circle around `center`. */
  async searchText(
    textQuery: string,
    center: LatLng,
    radiusMeters: number,
    opts: UsageContext & { pageToken?: string } = {},
  ): Promise<{ places: PlaceSummary[]; nextPageToken: string | null }> {
    const pageToken = opts.pageToken;
    type Raw = {
      places?: Array<{
        id: string;
        displayName?: { text: string };
        formattedAddress?: string;
        location?: { latitude: number; longitude: number };
        nationalPhoneNumber?: string;
        internationalPhoneNumber?: string;
        websiteUri?: string;
        googleMapsUri?: string;
        rating?: number;
        userRatingCount?: number;
        businessStatus?: string;
        primaryType?: string;
        types?: string[];
      }>;
      nextPageToken?: string;
    };
    const body = {
      textQuery,
      pageSize: 20,
      ...(pageToken ? { pageToken } : {}),
      locationBias: { circle: { center: { latitude: center.lat, longitude: center.lng }, radius: Math.min(radiusMeters, 50_000) } },
    };
    const data = await this.request<Raw>(`${BASE}/places:searchText`, { method: "POST", body: JSON.stringify(body) }, SEARCH_FIELDS);
    this.opts.onUsage?.({ provider: "GOOGLE_PLACES", operation: "searchText", units: 1, costUsd: this.opts.prices.textSearch, campaignId: opts.campaignId ?? null, meta: { textQuery } });
    return {
      places: (data.places ?? []).map((p) => ({
        id: p.id,
        name: p.displayName?.text ?? "Unknown business",
        address: p.formattedAddress ?? null,
        location: p.location ? { lat: p.location.latitude, lng: p.location.longitude } : null,
        phone: p.internationalPhoneNumber ?? p.nationalPhoneNumber ?? null,
        website: p.websiteUri ?? null,
        mapsUrl: p.googleMapsUri ?? null,
        rating: p.rating ?? null,
        reviewCount: p.userRatingCount ?? null,
        businessStatus: p.businessStatus ?? null,
        primaryType: p.primaryType ?? null,
        types: p.types ?? [],
      })),
      nextPageToken: data.nextPageToken ?? null,
    };
  }

  /** Reviews (up to 5), opening hours, photos and Google's short description. */
  async details(placeId: string, ctx: UsageContext = {}): Promise<PlaceDetails> {
    type Raw = {
      id: string;
      regularOpeningHours?: { weekdayDescriptions?: string[] };
      reviews?: Array<{
        rating?: number;
        text?: { text?: string };
        originalText?: { text?: string };
        authorAttribution?: { displayName?: string; uri?: string };
        publishTime?: string;
        relativePublishTimeDescription?: string;
      }>;
      photos?: Array<{ name: string; widthPx?: number; heightPx?: number; authorAttributions?: Array<{ displayName?: string; uri?: string }> }>;
      editorialSummary?: { text?: string };
    };
    const d = await this.request<Raw>(`${BASE}/places/${encodeURIComponent(placeId)}`, { method: "GET" }, DETAIL_FIELDS);
    this.opts.onUsage?.({ provider: "GOOGLE_PLACES", operation: "placeDetails", units: 1, costUsd: this.opts.prices.details, campaignId: ctx.campaignId ?? null, leadId: ctx.leadId ?? null });
    return {
      id: d.id ?? placeId,
      hours: d.regularOpeningHours?.weekdayDescriptions ?? [],
      reviews: (d.reviews ?? []).map((r) => {
        const authorName = (r.authorAttribution?.displayName ?? "").trim();
        return {
          authorName,
          firstName: authorName.split(/\s+/)[0] ?? "",
          rating: r.rating ?? null,
          text: (r.originalText?.text ?? r.text?.text ?? "").trim(),
          publishTime: r.publishTime ?? null,
          relativeTime: r.relativePublishTimeDescription ?? null,
          authorUri: r.authorAttribution?.uri ?? null,
        };
      }),
      photos: (d.photos ?? []).map((p) => ({
        name: p.name,
        widthPx: p.widthPx ?? null,
        heightPx: p.heightPx ?? null,
        attributions: (p.authorAttributions ?? []).map((a) => ({ displayName: a.displayName ?? "", uri: a.uri ?? null })),
      })),
      editorialSummary: d.editorialSummary?.text ?? null,
    };
  }

  /** Find a city's coordinates (one cheap text search). */
  async geocode(label: string, ctx: UsageContext = {}): Promise<LatLng & { address: string }> {
    type Raw = { places?: Array<{ location?: { latitude: number; longitude: number }; formattedAddress?: string }> };
    const data = await this.request<Raw>(`${BASE}/places:searchText`, { method: "POST", body: JSON.stringify({ textQuery: label, pageSize: 1 }) }, "places.location,places.formattedAddress");
    this.opts.onUsage?.({ provider: "GOOGLE_PLACES", operation: "geocode", units: 1, costUsd: this.opts.prices.textSearch, campaignId: ctx.campaignId ?? null, meta: { label } });
    const p = data.places?.[0];
    if (!p?.location) throw new PlacesError(`Couldn't find "${label}" on Google Maps`, 404);
    return { lat: p.location.latitude, lng: p.location.longitude, address: p.formattedAddress ?? label };
  }

  /** Download a listing photo (JPEG bytes), max `maxWidthPx` wide. */
  async photo(photoName: string, maxWidthPx = 1200, ctx: UsageContext = {}): Promise<{ bytes: Buffer; contentType: string }> {
    const res = await this.fetchImpl(`${BASE}/${photoName}/media?maxWidthPx=${maxWidthPx}`, {
      headers: { "X-Goog-Api-Key": this.opts.apiKey },
      redirect: "follow",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new PlacesError(`Google Places photo ${res.status}`, res.status);
    this.opts.onUsage?.({ provider: "GOOGLE_PLACES", operation: "placePhoto", units: 1, costUsd: this.opts.prices.photo, campaignId: ctx.campaignId ?? null, leadId: ctx.leadId ?? null });
    return { bytes: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get("content-type") ?? "image/jpeg" };
  }
}

/** Great-circle distance in miles. */
export function distanceMiles(a: LatLng, b: LatLng): number {
  const R = 3958.8;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
