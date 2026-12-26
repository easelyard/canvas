// Personal access tokens: what lets a person's own scripts and apps read this Canvas.

/** How many days a token may last; null never ends. The first is what a new one starts with. */
export const accessTokenDays = [30, 90, 365, null] as const
export type AccessTokenDays = (typeof accessTokenDays)[number]
export const accessTokenNameMax = 100

/** A token as its owner lists it. The token itself is shown once, when it is made. */
export interface AccessToken {
  id: string
  name: string
  createdAt: number
  expiresAt: number | null
  /** When it was last used, to the minute. */
  usedAt: number | null
}

export const isExpired = ({ expiresAt }: AccessToken) =>
  expiresAt !== null && expiresAt <= Date.now()
