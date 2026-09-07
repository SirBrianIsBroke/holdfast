export interface Seat {
  id: string;
  row: string;
  number: number;
  price: number;
  status: 'available' | 'held' | 'booked' | 'yours';
}

export interface Hold {
  id: string;
  seats: string[];
  total: number;
  expiresAt: number;
  status: 'held' | 'expired' | 'released' | 'confirmed';
}

export interface Booking {
  id: string;
  holdId: string;
  seats: string[];
  total: number;
  createdAt: number;
}

export interface Receipt {
  hold?: Hold;
  booking?: Booking;
  replayed: boolean;
}
export interface Activity {
  id: number;
  kind: string;
  detail: string;
  at: number;
}

export interface AppState {
  serverNow: number;
  show: {
    id: string;
    title: string;
    venue: string;
    startsAt: string;
    timezone: string;
    currency: string;
  };
  seats: Seat[];
  hold: Hold | null;
  bookings: Booking[];
  activity: Activity[];
}

export interface RaceResult {
  clients: number;
  winners: number;
  conflicts: number;
  errors: number;
  occupiedSeats: number;
  passed: boolean;
  outcomes: Array<{ client: number; outcome: string }>;
}
