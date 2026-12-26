export type RoomStatus = 'waiting' | 'playing' | 'finished';

export interface GtnRoom {
  id: string;
  code: string;
  host_player_id: string | null;
  status: RoomStatus;
  min_bound: number;
  max_bound: number;
  current_min: number;
  current_max: number;
  current_turn_player_id: string | null;
  last_exploded_player_id: string | null;
  revealed_secret: number | null;
  turn_seconds: number;
  turn_started_at: string | null;
  round_number: number;
  created_at: string;
  updated_at: string;
}

export interface GtnPlayer {
  id: string;
  room_id: string;
  client_token: string;
  nickname: string;
  avatar_color: string;
  seat_order: number;
  is_alive: boolean;
  wins: number;
  explosions: number;
  joined_at: string;
}

export interface GtnGuess {
  id: string;
  room_id: string;
  round_number: number;
  player_id: string;
  player_nickname: string;
  guess_value: number;
  result: 'safe_low' | 'safe_high' | 'boom';
  new_min: number;
  new_max: number;
  created_at: string;
}
