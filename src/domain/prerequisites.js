/**
 * @typedef {{ id: string, completedCourseIds: ReadonlySet<string> }} Learner
 * @typedef {{ eligible: boolean, missingCourseIds: string[] }} EligibilityDecision
 */

/**
 * Prerequisite rule: the learner must have completed every required course.
 *
 * @param {Learner} learner
 * @param {readonly string[]} requiredCourseIds
 * @returns {EligibilityDecision}
 */
export function evaluatePrerequisites(learner, requiredCourseIds) {
  const missingCourseIds = requiredCourseIds.filter(
    (courseId) => !learner.completedCourseIds.has(courseId),
  );
  return { eligible: missingCourseIds.length === 0, missingCourseIds };
}
