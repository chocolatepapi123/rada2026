import { 
  BusinessAccount, 
  BusinessOffer,
  SpotItem, 
  EventItem, 
  StatusPost, 
  DatingProfile, 
  ChatConversation, 
  VaultTicket, 
  EmergencyContact,
  CollectionFolder,
  OutingPlan,
  SpotClaimRequest
} from '../types.ts';

/** No hardcoded/demo offers: offers load exclusively from Supabase rada_listings (kind='offer', status='published'). */
export const initialOffers: BusinessOffer[] = [];

export const LEGACY_OFFER_IDS = [
  'off-1', 'off-2', 'off-3', 'off-4', 'off-5', 'off-6',
  'off-7', 'off-8', 'off-9', 'off-10', 'off-11', 'off-12',
  'nbo-offer-1', 'nbo-offer-2', 'nbo-offer-3', 'nbo-offer-4', 'nbo-offer-5',
  'nbo-offer-6', 'nbo-offer-7', 'nbo-offer-8', 'nbo-offer-9', 'nbo-offer-10',
];

/** No hardcoded demo businesses: live businesses load from Supabase. */
export const initialBusinesses: BusinessAccount[] = [];

// 10 Detailed Realistic Nairobi & Kiambu Spots spanning all requested regions:
// Westlands, Kilimani, Karen, Nairobi CBD, Lavington, Parklands, Mombasa Rd, Ruiru, Kiambu Town, Thika
/** Titles of the old hardcoded demo spots. Used only to purge copies cached in localStorage / old cloud rows. */
export const LEGACY_MOCK_SPOT_TITLES: string[] = ["Ink & Drink Bar & Lounge", "Mama Rocks Gourmet Burgers", "The Talisman Restaurant & Gardens", "CJ\\", "Pallet Cafe Lavington", "Diamond Plaza Street Food Bazaar", "Ole Sereni Rooftop Waterhole", "Rainbow Ruiru Resort & Choma Terrace", "Wadi Degla Club & Gardens", "Cravers Grill Thika & Nightspot", "Karura Forest Canopy & Biking Trails", "Nairobi Arboretum Nature Walk & Botanical Groves", "Paint & Sip Nairobi Studio", "Nairobi VR & Simulator Gaming Arena", "Oloolua Nature Trail & Waterfall Caves", "Paintball Fury & Archery Tactical Arena", "MadMax Karting & Two Rivers Grand Prix", "Pins & Strikes Luxury Bowling Alley", "ClayWorks Pottery & Glaze Studio", "Ngong Hills Ridge Hike & Windmill Summit"];

/** No mock spots: every spot comes from Supabase (`unclaimedspots` + merchant-created listings). */
export const initialSpots: SpotItem[] = [];

export const initialEvents: EventItem[] = [];


export const initialStatuses: StatusPost[] = [];

/** Real registered members from Supabase profiles are used. No fake mock accounts. */
export const discoveryProfiles: DatingProfile[] = [];

export const initialConversations: ChatConversation[] = [];

// No sample tickets: every person starts with an empty Vault.
export const initialTickets: VaultTicket[] = [];

// No sample contacts: SOS must only ever message numbers the person added themselves.
export const initialContacts: EmergencyContact[] = [];

/** Ids of the old built-in sample items. They are stripped from any data already saved on a device. */
export const LEGACY_SAMPLE_TICKET_IDS = ['t-1', 't-2'];
export const LEGACY_SAMPLE_CONTACT_IDS = ['ec-1', 'ec-2'];

export const initialFolders: CollectionFolder[] = [];

const LEGACY_DEFAULT_FOLDER_PAIRS = new Map<string, string>([
  ['f-1', 'weekend vibes'],
  ['f-2', 'date ideas'],
  ['f-3', 'outdoor moves'],
  ['folder-1', 'birthday move'],
  ['folder-2', 'sunday chill'],
  ['folder-3', 'date ideas'],
]);

/** Remove legacy built-in default folders unless the user has saved items inside them. */
export function stripUntouchedDefaultFolders(
  folders: CollectionFolder[],
  items: { folderId?: string }[] = []
): CollectionFolder[] {
  if (!Array.isArray(folders)) return [];
  const usedIds = new Set(items.map((i) => i?.folderId).filter(Boolean));
  return folders.filter((f) => {
    const expectedName = LEGACY_DEFAULT_FOLDER_PAIRS.get(f.id);
    if (!expectedName) return true;
    const matchesDefaultName = String(f.name || '').trim().toLowerCase() === expectedName;
    if (!matchesDefaultName) return true;
    return usedIds.has(f.id);
  });
}

export const initialOutings: OutingPlan[] = [];

export const initialSpotClaims: SpotClaimRequest[] = [];

