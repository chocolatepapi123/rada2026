/** Platform owner. UI gate only: real enforcement must live in Supabase RLS / RPCs (see admin_migration.sql). */
export const ADMIN_EMAIL = 'hello.rada.app@gmail.com';
export const OFFICIAL_ADMIN_EMAIL = 'hello.rada.app@gmail.com';
/** The only admin account. UI gate only; the database enforces the same rule (account_grants + triggers). */
export const ADMIN_EMAILS: string[] = ['hello.rada.app@gmail.com'];

export type UserRole = 'user' | 'merchant' | 'admin';

/** True when the account is the platform official super admin. */
export function isOfficialAdmin(userOrEmail?: { email?: string | null } | string | null): boolean {
  if (!userOrEmail) return false;
  const email = typeof userOrEmail === 'string' ? userOrEmail : userOrEmail.email;
  if (!email) return false;
  const emailLower = email.trim().toLowerCase();
  return ADMIN_EMAILS.includes(emailLower);
}

/** Configurable granular limits and permissions for delegated sub-admins. */
export interface AdminPermissions {
  canManageSpots: boolean; // Add, edit, delete spots and community submissions
  canApproveClaims: boolean; // Review and approve/reject spot ownership claims
  canVerifyMerchants: boolean; // Review and verify business accounts
  canManageUsers: boolean; // Suspend/unblock users and revoke host/biz roles
  canManageSubscriptions: boolean; // View and manage merchant subscription plans
  canManageCinema: boolean; // Manage cinema movies and showings
  maxDailyApprovals?: number; // Daily ceiling for reviews/approvals (e.g., 5, 10, 25, 50, or 999 for unlimited)
}

export const DEFAULT_DELEGATED_PERMISSIONS: AdminPermissions = {
  canManageSpots: true,
  canApproveClaims: true,
  canVerifyMerchants: false,
  canManageUsers: false,
  canManageSubscriptions: false,
  canManageCinema: true,
  maxDailyApprovals: 10,
};

export const SUPER_ADMIN_PERMISSIONS: AdminPermissions = {
  canManageSpots: true,
  canApproveClaims: true,
  canVerifyMerchants: true,
  canManageUsers: true,
  canManageSubscriptions: true,
  canManageCinema: true,
  maxDailyApprovals: 9999,
};

/** True when the account is the platform owner or carries the admin role. */
export function isPlatformAdmin(user?: { email?: string | null; role?: string | null } | null): boolean {
  if (!user) return false;
  return isOfficialAdmin(user) || user.role === 'admin';
}

export type BusinessCategory = 'hospitality' | 'event_organizer';

export type OfferCategory = 'Tickets' | 'Food' | 'Drinks' | 'Apparel' | 'Special Deals';

export interface BusinessOffer {
  id: string;
  businessId: string;
  businessName: string;
  businessCategory: BusinessCategory;
  title: string;
  description: string;
  category: OfferCategory;
  discount: string;
  posterUrl?: string;
  validUntil?: string;
  claimCode?: string;
  actionUrl?: string;
  createdAt?: string;
  /** Offer builder: last day the offer can be claimed (YYYY-MM-DD). Enforced by the database. */
  endsAt?: string;
  /** Offer builder: total number of codes that can be claimed. Empty = unlimited. */
  maxRedemptions?: number;
  /** Offer builder: fine print shown to customers. */
  terms?: string;
  /** What the venue is offering, in plain words (e.g. "Live band + 2-for-1 cocktails"). Also shown as the pill (`discount`). */
  highlight?: string;
  /** Venue name and where to find it (area / address). */
  venue?: string;
  area?: string;
  location?: string;
  spotId?: string | number;
  /** Dates (YYYY-MM-DD) and daily times (HH:mm). endsAt above is the last day. */
  startsAt?: string;
  startTime?: string;
  endTime?: string;
  /** Days it runs, 0 = Sunday ... 6 = Saturday. Empty = every day in the date range. */
  daysOfWeek?: number[];
  /** Who it is for (Everyone, Couples, Students...). */
  audience?: string;
  /** How people book or ask: phone and/or a link. */
  contactPhone?: string;
  bookingUrl?: string;
}

export interface SpecialOffer {
  id: string;
  title: string;
  discount: string;
  description: string;
  expires?: string;
}

export type SubscriptionStatus = 'active' | 'trialing' | 'past_due' | 'canceled' | 'none';

export interface BusinessAccount {
  id: string;
  ownerId?: string;
  name: string;
  category: BusinessCategory;
  email: string;
  phone: string;
  whatsapp: string;
  neighborhood: string;
  address: string;
  bio: string;
  logo: string;
  coverImage?: string;
  
verified: boolean;
verificationStatus?: 'pending' | 'approved' | 'rejected';
verificationNote?: string;
verifiedAt?: string;
verifiedBy?: string;
instagram?: string;
/** Subscription / billing state (mirrors rada_businesses.subscription_* or data.subscription*). */
subscriptionStatus?: SubscriptionStatus;
subscriptionPlan?: string;
subscriptionAmount?: number;
subscriptionRenewsAt?: string;
/** Set when an admin suspends the merchant's listing privileges. */
isSuspended?: boolean;

  createdDate: string;
  discography?: string[];
  pinnedImages?: string[];
  specialOffers?: SpecialOffer[];
}

export interface MenuItem {
  id: string;
  name: string;
  category?: string;
  price: string;
  description: string;
  isSpecial?: boolean;
}

export interface Review {
  id: string;
  user_id?: string;
  userId?: string;
  spotId?: string | number;
  userName: string;
  userHandle: string;
  userAvatar: string;
  rating: number;
  date: string;
  comment: string;
  images?: string[];
}

export type MainSpotCategory = 
  | 'restaurants_dining'
  | 'nature'
  | 'creative_leisure'
  | 'tech_gaming'
  | 'action_sports'
  | 'date_spots'
  | 'clubs_lounges'
  | 'cafes_bakeries'
  | 'hotels_luxury'
  | 'vacation_escapes';

export type SpotCategory = 
  | MainSpotCategory
  | 'restaurants' 
  | 'nightlife' 
  | 'cafes' 
  | 'vacation' 
  | 'hotels' 
  | 'activities' 
  | 'outdoors' 
  | 'social_activities'
  | 'connect_with_nature'
  | 'outdoor_fitness'
  | 'creative_arts'
  | 'spa_wellness'
  | 'event_space'
  | (string & {}); // the 17 DB labels, e.g. 'Hotels & Stays'

export interface ActivityItem {
  id: string;
  name: string;
  price: string;
  duration?: string;
  description: string;
  equipmentProvided?: string;
}

export interface SpotItem {
  id: number | string;
  title: string;
  category: SpotCategory;
  /** true when returned from external fallback search and not yet saved to RADAA's database. */
  isOutsidePlace?: boolean;
  /** true when saved from outside search and currently has no photos yet. */
  isSavedOutsideSpot?: boolean;
  /** true when spot has a genuine cover photo. */
  hasRealPhoto?: boolean;
  /** true when spot originates from unclaimedspots catalog. */
  isUnclaimedImport?: boolean;
  outsideSource?: string;
  outsideSourceId?: string;
  /** Additional categories the spot also belongs to (Supabase `extra_categories`). */
  extra_categories?: string[];
  /** Set by rankSpots(): premium score and (with Near You) distance in km. */
  premiumScore?: number;
  distanceKm?: number;
  /** false when lat/lng are a city-centre fallback rather than real coordinates. */
  hasCoords?: boolean;
  verified?: boolean;
  subcategory?: string;
  neighborhood: string;
  exactLocationTag?: string;
  landmark?: string;
  lat: number;
  lng: number;
  rating: string;
  reviewCount?: number;
  price: string;
  address: string;
  img: string;
  images?: string[];
  photos?: string[];
  reviews?: Review[];
  description?: string;
  menuImages?: string[];
  menuItems?: MenuItem[];
  specialOffers?: SpecialOffer[];
  businessId?: string;
  merchantId?: string;
  isUserUploaded?: boolean;
  status?: 'pending_approval' | 'approved' | 'rejected' | string;
  submitted_by_user_id?: string;
  submitted_by_name?: string;
  submitted_by_email?: string;
  submittedAt?: string;
  tags?: string[];
  vibes?: string[];
  /**
   * false = published by an admin on behalf of a venue; no merchant owns it yet and any verified
   * business may claim it. undefined/true = owned (all pre-existing spots).
   */
  is_claimed?: boolean;
  /** Admin-published listing (not created by a business account). */
  isAdminPublished?: boolean;
  claimedByBusinessId?: string;
  claimedAt?: string;
  hasPendingClaim?: boolean;
  pendingClaimId?: string;
  pendingClaimBusinessId?: string;
  phone?: string;
  openingHours?: string;
  // Dynamic Category-Specific Metadata
  // 1. Restaurants and dining
  diningTypes?: string;
  cuisineTypes?: string[];
  featuredDishes?: string[];
  menuUploadUrl?: string;
  // 2. Nature & Outdoors
  equipmentToCarry?: string;
  equipmentNeeded?: string;
  equipmentProvided?: string;
  skillLevel?: 'All Levels' | 'Beginner' | 'Intermediate' | 'Advanced' | string;
  whatToBring?: string;
  // 3. Creative and leisure
  craftActivities?: string;
  workshopDetails?: string;
  // 4. Tech and Gaming
  pricePerHour?: string;
  timeSlots?: string;
  availableGames?: string[] | string;
  gameConsoles?: string;
  activitySchedule?: string;
  // 5. Action and sports
  sportTypes?: string;
  // 6. Date spots
  atmosphereTags?: string[];
  bookingOptions?: string;
  // 7. Clubs and lounges
  nightlifeOptions?: string;
  bottleServiceOptions?: string;
  // 8. Cafes and Bakeries
  coffeePastryMenu?: string;
  workFriendlyTags?: string[];
  // 9. Hotels and luxury stays
  roomTypes?: string;
  amenitiesList?: string[];
  // 10. Vacation spots and escapes
  weekendGetawayDetails?: string;
  dayPassDetails?: string;
  // Venues & general
  capacity?: string | number;
  amenitiesAV?: string[];
  bookingPolicies?: string;
  // Social Links & Web
  website?: string;
  instagram?: string;
  socialLinks?: {
    website?: string;
    instagram?: string;
  };
  // Tailored activity fields for non-food categories
  activityType?: string;
  bookingSlots?: string;
  groupSizeMin?: number | string;
  groupSizeMax?: number | string;
  activitiesList?: ActivityItem[];
  difficulty?: 'Easy' | 'Moderate' | 'Challenging' | 'Expert' | string;
  distanceDuration?: string;
  meetingPoint?: string;
}

export interface Artist {
  name: string;
  role: string;
  img: string;
}

export interface TicketTier {
  name: string;
  /** Display string, e.g. "KES 1,500", "Free" */
  price: string;
  perks?: string;
  /** Numeric price (live events) – used for price filters and sorting */
  priceValue?: number | null;
  currency?: string;
  /** available | upcoming | sold_out ... (live events) */
  status?: string;
}

export interface EventItem {
  id: number | string;
  title: string;
  category: 'concerts' | 'nightlife' | 'art' | 'cinemas' | 'tech' | 'sports' | 'online';
  genre?: string;
  date: string;
  time?: string;
  location: string;
  lat: number;
  lng: number;
  img: string;
  images?: string[];
  goingCount: number;
  url: string;
  dressCode?: string;
  artists: Artist[];
  tiers: TicketTier[];
  description?: string;
  businessId?: string;
  isOnline?: boolean;
  meetingUrl?: string;
  platform?: string;
  createdByUserId?: string;
  isUserCreated?: boolean;
  // ---- live events from public.external_events (all optional) ----
  /** ISO timestamp (UTC) – drives date filters and sorting */
  startAt?: string;
  endAt?: string;
  /** mookh | ticketsasa | tikiti */
  source?: string;
  host?: string;
  address?: string;
  currency?: string;
  country?: string;
  /** category slugs from public.external_events.categories / public.event_categories */
  categories?: string[];
  /** Google Place ID when the scraper found one */
  placeId?: string;
  priceMin?: number | null;
  tags?: string[];
}

/** One purchasable showing, with a direct link to buy that exact time. */
export interface CinemaShowtime {
  id: string;
  venue: string;
  venueKey: string;
  /** YYYY-MM-DD */
  date: string;
  /** "19:20" (24h, Nairobi time) */
  time: string | null;
  startsAt?: string | null;
  format?: string | null;
  screen?: string | null;
  priceKes?: number | null;
  bookingUrl: string;
}

/** A cinema the film plays at, with that cinema's own booking page. */
export interface CinemaVenueLink {
  venue: string;
  venueKey: string;
  bookingUrl: string;
}

export interface CinemaMovie {
  id: number | string;
  title: string;
  genre?: string;
  /** Normalized genre labels from cinema_movies.genres / movie_genres */
  genres?: string[];
  /** Release date (YYYY-MM-DD) from the live feed. */
  date: string;
  /** "2D" | "3D" | "IMAX" (older feed: rating or "Now Showing" label). */
  format: string;
  img: string;
  /** Direct movie page link. */
  url: string;
  /** Ticket / booking link built per movie. */
  bookingUrl: string;
  /** Cinema name (used as the filter key). */
  location?: string;
  locationName?: string;
  /** Showtimes text (summary). */
  times?: string;
  /** anga | century | kenyabuzz | unseen */
  provider?: string;
  synopsis?: string;
  rating?: string;
  runtimeMin?: number;
  language?: string;
  trailerUrl?: string;
  status?: 'now_showing' | 'coming_soon' | 'special';
  /** Every cinema this film plays at on this provider. */
  venues?: CinemaVenueLink[];
  /** Individual showtimes (providers that expose them, e.g. Anga). */
  showtimes?: CinemaShowtime[];
}

export interface StatusReply {
  id: string;
  author: string;
  handle: string;
  avatar: string;
  timeAgo: string;
  text: string;
  hiddenAt?: string | null;
  hiddenReason?: string | null;
}

export interface StatusPost {
  id: string;
  userId?: string;
  /** ISO time the status was posted. Drives the 12-hour expiry; demo posts without it never expire. */
  createdAt?: string;
  author: string;
  handle: string;
  avatar: string;
  timeAgo: string;
  text: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video';
  locationName?: string;
  replies?: StatusReply[];
  hiddenAt?: string | null;
  hiddenReason?: string | null;
}

export interface DatingProfile {
  id: number | string;
  name: string;
  handle: string;
  loc: string;
  img: string;
  bio?: string;
  vibes?: string[];
}

export interface UserProfile {
  id?: string;
  /** Private. Only ever shown to the account owner (e.g. Account Settings), never on public surfaces. */
  name: string;
  /** Unique lowercase username without the "@" (3-20 chars: a-z, 0-9, _ or -). */
  username?: string;
  /** Public identity, always "@" + username. This is the ONLY name shown to other people. */
  handle: string;
  avatar: string;
  bio: string;
  loc: string;
  vibes?: string[];
  /**
   * Professional (creator/host) account. Switching is instant and self-serve: there is no
   * review or approval step. Mirrors profiles.is_creator in Supabase.
   */
  is_creator?: boolean;
  /** RADA-approved verification. Set by admin only (locked in the database). Drives the shield badge. */
  is_verified?: boolean;
  /** Mirrors profiles.account_type. */
  account_type?: AccountType;
  /** ISO time the account was switched to professional. */
  professional_since?: string;
  email?: string;
  role?: UserRole;
  is_suspended?: boolean;
}

export type AccountType = 'personal' | 'professional';

/** Outing analytics for professional accounts. null = no data available yet (shown as an empty state, never mock data). */
export interface HostAnalytics {
  impressions: number | null;
  eventSaves: number | null;
  profileViews: number | null;
  rsvps: number | null;
}

/** Advanced host controls, stored per user. */
export interface HostControls {
  featuredSpots: boolean;
  priorityListing: boolean;
}

export interface ChatMessage {
  id: string;
  sender: 'me' | 'them' | 'system';
  text: string;
  time: string;
  createdAt?: string;
  editedAt?: string;
  media?: Record<string, any>;
  replyTo?: {
    id: string;
    sender: string;
    text: string;
  };
  audioUrl?: string;
  audioDuration?: number;
  videoNoteUrl?: string;
  videoUrl?: string;
  videoDuration?: number;
  dateInvite?: {
    spotTitle: string;
    address: string;
    date: string;
    time: string;
    accepted?: boolean;
  };
  photos?: string[];
}

export type ChatTheme = 'terracotta' | 'midnight' | 'emerald' | 'sunset' | 'cyberpunk';

export interface ChatConversation {
  id: string;
  name: string;
  avatar: string;
  type: 'direct' | 'group';
  lastMessage: string;
  theme?: ChatTheme;
  members?: string[];
  messages: ChatMessage[];
  outingId?: string;
  outingTitle?: string;
  isTemporary?: boolean;
  requestStatus?: 'pending' | 'declined' | 'accepted' | null;
  requestFrom?: string | null;
}

export interface VaultTicket {
  id: string;
  title: string;
  dateStr: string;
  locationStr: string;
  type: 'Verified Ticket Pass' | 'Vault Synced Outing' | 'Cinema Movie Pass';
  qrCodeUrl?: string;
  outingId?: string;
}

export interface EmergencyContact {
  id: string;
  name: string;
  phone: string;
}

export interface RadaStore {
  spots: SpotItem[];
  events: EventItem[];
}

export interface CollectionFolder {
  id: string;
  name: string;
  createdAt: string;
  emoji?: string;
  description?: string;
}

export interface SavedItem {
  id: string | number;
  kind: 'spot' | 'event' | 'offer' | 'thrift';
  savedAt: string;
  folderId?: string;
}

export interface OutingAttendee {
  id: string;
  outingId: string;
  userId: string;
  userName: string;
  userAvatar: string;
  userHandle?: string;
  /** awaiting_payment: approved by the host, ticket must be paid before payBy or the approval is cancelled */
  status: 'pending' | 'joined' | 'approved' | 'declined' | 'awaiting_payment';
  payBy?: string | null;
  isVerified?: boolean;
  requestedAt: string;
}

export interface OutingPlan {
  id: string;
  /** True when the host registered during the early-registration window (listed first in Outings). */
  isEarlyHost?: boolean;
  hostId: string;
  hostName: string;
  hostAvatar: string;
  hostHandle?: string;
  isHostVerified?: boolean;
  spotId?: number | string;
  spotTitle: string;
  spotAddress?: string;
  spotImage?: string;
  spotCategory?: string;
  date: string;
  time: string;
  maxAttendees: number;
  currentAttendeesCount?: number;
  description: string;
  accessType: 'open';
  tags?: string[];
  status?: 'active' | 'full' | 'completed' | 'cancelled';
  createdAt?: string;
  attendees?: OutingAttendee[];
}


// =====================================================================
// ADMIN
// =====================================================================
export interface AdminUserRecord {
  id: string;
  name: string;
  username?: string;
  email?: string;
  avatar?: string;
  role: UserRole;
  isCreator: boolean;
  isMerchant: boolean;
  businessIds: string[];
  isSuspended: boolean;
  suspendedReason?: string;
  suspendedAt?: string;
  createdAt?: string;
  isOfficialAdmin?: boolean;
  adminPermissions?: AdminPermissions;
}

export interface PlatformStats {
  totalUsers: number | null;
  totalSpots: number | null;
  totalEvents: number | null;
  totalBusinesses: number | null;
  professionalHosts: number | null;
  unclaimedSpots: number | null;
}

/** Fields an admin supplies when publishing a spot with no business account behind it. */
export interface UnclaimedSpotInput {
  title: string;
  category: SpotCategory;
  neighborhood: string;
  address: string;
  description?: string;
  phone?: string;
  openingHours?: string;
  price?: string;
  img?: string;
  lat?: number;
  lng?: number;
  website?: string;
  instagram?: string;
}

export interface CommunitySpotInput {
  title: string;
  category: SpotCategory;
  neighborhood: string;
  address?: string;
  description: string;
  price: string;
  tags?: string[];
  photos?: string[];
  lat?: number;
  lng?: number;
  submitted_by_user_id?: string;
  submitted_by_name?: string;
  submitted_by_email?: string;
}

export interface SpotClaimRequest {
  id: string;
  spotId: number | string;
  spotTitle: string;
  spotCategory?: string;
  spotNeighborhood?: string;
  spotAddress?: string;
  spotImg?: string;
  businessId: string;
  businessName: string;
  businessCategory?: BusinessCategory;
  businessPhone?: string;
  businessEmail?: string;
  businessLogo?: string;
  applicantUserId?: string;
  applicantName?: string;
  applicantHandle?: string;
  claimantRole: string;
  contactPhone: string;
  contactEmail: string;
  officialSocialUrl?: string;
  proofNote: string;
  proofDocuments: string[];
  status: 'pending' | 'approved' | 'rejected';
  rejectionReason?: string;
  createdAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
}
