/**
 * Domain result types. Service operations never throw for domain-level
 * problems; they return one of these frozen result objects instead.
 *
 * @typedef {{ code: string, message: string, details?: Record<string, unknown> }} DomainError
 * @typedef {{ ok: true, value: Record<string, unknown> }} Success
 * @typedef {{ ok: false, error: DomainError }} Failure
 * @typedef {Success | Failure} Result
 */

export const ErrorCode = Object.freeze({
  INVALID_REQUEST: 'INVALID_REQUEST',
  UNKNOWN_OFFERING: 'UNKNOWN_OFFERING',
  UNKNOWN_LEARNER: 'UNKNOWN_LEARNER',
  ALREADY_ENROLLED: 'ALREADY_ENROLLED',
  ALREADY_WAITLISTED: 'ALREADY_WAITLISTED',
  PREREQUISITES_NOT_MET: 'PREREQUISITES_NOT_MET',
  NOT_ENROLLED: 'NOT_ENROLLED',
  ALREADY_DROPPED: 'ALREADY_DROPPED',
  NOT_WAITLISTED: 'NOT_WAITLISTED',
  ALREADY_LEFT_WAITLIST: 'ALREADY_LEFT_WAITLIST',
  /** A collaborator (e.g. the learner directory) failed; state was left untouched. */
  DEPENDENCY_FAILURE: 'DEPENDENCY_FAILURE',
});

export const Outcome = Object.freeze({
  ENROLLED: 'ENROLLED',
  WAITLISTED: 'WAITLISTED',
  DROPPED: 'DROPPED',
  LEFT_WAITLIST: 'LEFT_WAITLIST',
});

/** A learner's relationship to the offering. */
export const LearnerStatus = Object.freeze({
  NONE: 'NONE',
  ENROLLED: 'ENROLLED',
  WAITLISTED: 'WAITLISTED',
  DROPPED: 'DROPPED',
  LEFT_WAITLIST: 'LEFT_WAITLIST',
});

/** Why a waitlisted learner was skipped (and removed) during promotion. */
export const SkipReason = Object.freeze({
  UNKNOWN_LEARNER: 'UNKNOWN_LEARNER',
  PREREQUISITES_NOT_MET: 'PREREQUISITES_NOT_MET',
});

/** @returns {Success} */
export function ok(value) {
  return Object.freeze({ ok: true, value: Object.freeze(value) });
}

/** @returns {Failure} */
export function fail(code, message, details) {
  const error = details === undefined ? { code, message } : { code, message, details };
  return Object.freeze({ ok: false, error: Object.freeze(error) });
}
