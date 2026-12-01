import { CourseOffering, EnrollmentService, InMemoryLearnerDirectory } from '../src/index.js';

export const OFFERING_ID = 'CS201-F26-01';
export const PREREQ = 'CS101';

/**
 * Builds a service with `capacity` seats and one prerequisite (CS101).
 * `eligible` learners have completed CS101; `ineligible` learners have not.
 */
export function setup({
  capacity = 2,
  eligible = [],
  ineligible = [],
  latencyMs = 0,
  directory,
} = {}) {
  const learners = directory ?? new InMemoryLearnerDirectory({ latencyMs });
  for (const id of eligible) learners.addLearner({ id, completedCourseIds: [PREREQ] });
  for (const id of ineligible) learners.addLearner({ id, completedCourseIds: [] });

  const offering = new CourseOffering({
    id: OFFERING_ID,
    courseId: 'CS201',
    maxCapacity: capacity,
    prerequisiteCourseIds: [PREREQ],
  });
  const service = new EnrollmentService({ offering, learnerDirectory: learners });

  const req = (learnerId) => ({ offeringId: OFFERING_ID, learnerId });
  return {
    service,
    learners,
    offering,
    enroll: (id) => service.enroll(req(id)),
    drop: (id) => service.drop(req(id)),
    status: (id) => service.getStatus(req(id)).value.status,
  };
}

export const range = (n, prefix = 'L') => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
