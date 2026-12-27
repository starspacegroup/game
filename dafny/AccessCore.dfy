// Who is let in, proved, compiled to JS for src/lib/server/access.ts.
// Pure: the TS checks the HMAC (Web Crypto, not proved) and passes the result in.
// Time is epoch milliseconds.

module AccessCore {
  // A signed session or ticket is accepted.
  function Accept(sigOk: bool, expiresAt: int, now: int, devClaim: bool, devBuild: bool): bool {
    sigOk && now < expiresAt && (devClaim ==> devBuild)
  }

  // A room is changed or deleted. `userId` is empty when nobody is signed in.
  function CanManageRoom(userId: string, creatorId: string, isAdmin: bool): bool {
    isAdmin || (userId != "" && userId == creatorId)
  }

  lemma NothingUnsigned(expiresAt: int, now: int, devClaim: bool, devBuild: bool)
    ensures !Accept(false, expiresAt, now, devClaim, devBuild)
  {}

  lemma NothingExpired(sigOk: bool, expiresAt: int, now: int, devClaim: bool, devBuild: bool)
    requires now >= expiresAt
    ensures !Accept(sigOk, expiresAt, now, devClaim, devBuild)
  {}

  lemma NoDevSessionInProduction(sigOk: bool, expiresAt: int, now: int)
    ensures !Accept(sigOk, expiresAt, now, true, false)
  {}

  lemma SignedOutManagesNothing(creatorId: string)
    ensures !CanManageRoom("", creatorId, false)
  {}

  lemma OnlyCreatorOrAdmin(userId: string, creatorId: string, isAdmin: bool)
    requires CanManageRoom(userId, creatorId, isAdmin)
    ensures isAdmin || userId == creatorId
  {}
}
