/** Notifications domain: in-app notifications and Web Push subscriptions. */

export interface Notification {
  id: string;
  userId: string;
  type: string;
  title: string;
  message: string;
  url: string;
  read: boolean;
  createdAt: string;
  metadata?: Record<string, unknown>;
}

export interface CreateNotificationInput {
  userId: string;
  title: string;
  message: string;
  type?: string;
  url?: string;
  id?: string;
  createdAt?: string;
  metadata?: Record<string, unknown>;
}

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export interface PushSubscription {
  userId: string;
  endpointHash: string;
  endpoint: string;
  keys: PushSubscriptionKeys;
  userAgent: string;
  createdAt: string;
  updatedAt: string;
}
