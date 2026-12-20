/** Social domain: posts and generic interactions (likes/bookmarks/comments) over POST or VACANCY targets. */

export enum InteractionTargetType {
  POST = "POST",
  VACANCY = "VACANCY",
}

export interface PostCounters {
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
}

export interface Post {
  id: string;
  author: string;
  authorUuid: string;
  role: string;
  authorAvatar?: string;
  content: string;
  media?: string;
  pdfUrl?: string;
  pdfName?: string;
  createdAt: string;
  counters: PostCounters;
}

export interface Comment {
  id: string;
  targetType: InteractionTargetType;
  targetId: string;
  author: string;
  content: string;
  parentId?: string;
  createdAt: string;
  isDeleted: boolean;
}

export interface TargetInteractions {
  likes: string[];
  bookmarks: string[];
  comments: Comment[];
}
