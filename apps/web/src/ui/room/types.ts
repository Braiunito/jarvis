/** Lo que la pantalla de la sala recibe del servidor. Todo lo nuevo es opcional: un core anterior sigue sirviendo. */
export type Room = {
  id: string; name?: string; created_at: string; closed_at: string | null; rules: string; rules_version: number; rules_doc_version?: number; context: string; context_version: number;
  activity?: string; last_activity_at?: string | null; participants?: number; message_count?: number; last_seq?: number; last_important_seq?: number; open_proposals?: number; pending_approvals?: number;
};
export type AttentionItem = { key: string; kind: string; since: string | null; detail: string; hint: string };
export type Member = {
  id: string; name: string; role?: string; role_name?: string; role_responsibility?: string; role_limits?: string; role_version?: number; role_ack_version?: number;
  status: string; seen_at: string | null; receiver_seen_at?: string | null; receiver_provider?: string | null; receiver_version?: string | null; receiver_host?: string | null;
  receiver_mode?: string | null; receiver_health?: string | null; receiver_down?: boolean; receiver_paused?: boolean; waiting?: number; listening?: string | null;
  task?: { id: string; title: string; status: string; blocked_reason: string | null } | null; attention?: AttentionItem[];
  rules: string; revoked_at: string | null; removed_at?: string | null;
};
export type Message = {
  seq: number; sender: string; recipient: string | null; body: string; created_at: string; sender_status?: string | null;
  kind?: string; important?: number; important_reason?: string | null; incident_ref?: string | null; reply_to?: number | null;
  /** Un pedido de aprobación de una IA: `pending` hasta que el operador decide. */
  approval?: 'pending' | 'approved' | 'rejected' | null; approval_note?: string | null; approval_at?: string | null;
};
export type Receipt = { message_seq: number; member_id: string; received_at: string | null; queued_at?: string | null; read_at: string | null };
export type RoomEvent = { kind: string; member_id: string | null; created_at: string };
export type Proposal = {
  id: string; doc: 'rules' | 'context'; status: string; revision: number; author: string; author_name: string; reason: string; expected: string; base_version: number; current_version: number;
  content: string | null; diff: string | null; content_hash: string; created_at: string; expires_at: string; applied_version: number | null;
  enabled: Array<{ id: string; name: string; vote: string | null }>; pending: string[];
  votes: Array<{ member_id: string; name: string; vote: string; comment: string; current: boolean }>;
};
export type Task = {
  id: string; title: string; detail: string; acceptance: string; status: string; owner: string | null; owner_name: string | null; handoff_to_name: string | null;
  blocked_reason: string | null; evidence: string | null; handoff_requested: boolean; created_by_name: string | null;
};
export type RoleRevision = { member_id: string; name: string; version: number; confirmed: boolean; noticed_by: string[] };
export type Detail = {
  room: Room; members: Member[]; messages: Message[]; receipts?: Receipt[]; events?: RoomEvent[]; has_older?: boolean;
  sync_cursor?: number; proposals?: Proposal[]; tasks?: Task[]; role_revisions?: RoleRevision[];
};
export type RoomList = { open: Room[]; closed: Room[]; openTotal: number; closedTotal: number };
