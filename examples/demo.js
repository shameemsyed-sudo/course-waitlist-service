// Walk-through of the service's main paths, using only the public API.
// Run: npm run demo
import {
  CourseOffering, EnrollmentService, InMemoryLearnerDirectory,
} from '../src/index.js';

const OFFERING = 'CS201-F26-01';

const learners = new InMemoryLearnerDirectory()
  .addLearner({ id: 'ana', completedCourseIds: ['CS101'] })
  .addLearner({ id: 'ben', completedCourseIds: ['CS101'] })
  .addLearner({ id: 'cal', completedCourseIds: ['CS101'] })
  .addLearner({ id: 'dee', completedCourseIds: ['CS101'] })
  .addLearner({ id: 'eve', completedCourseIds: ['CS101'] })
  .addLearner({ id: 'ivan', completedCourseIds: [] });

const service = new EnrollmentService({
  offering: new CourseOffering({
    id: OFFERING, courseId: 'CS201', maxCapacity: 2, prerequisiteCourseIds: ['CS101'],
  }),
  learnerDirectory: learners,
});

const req = (learnerId) => ({ offeringId: OFFERING, learnerId });
const show = (label, result) => {
  const body = result.ok ? result.value : result.error;
  console.log(`${label.padEnd(30)} ${result.ok ? 'OK  ' : 'FAIL'} ${JSON.stringify(body)}`);
};
const state = () => {
  const s = service.snapshot();
  console.log(`${''.padEnd(30)} state: enrolled=${JSON.stringify(s.enrolled)} waitlist=${JSON.stringify(s.waitlist)}`);
};

show('enroll ana', await service.enroll(req('ana')));
show('enroll ben', await service.enroll(req('ben')));
show('enroll ivan (no CS101)', await service.enroll(req('ivan')));
show('enroll cal (full)', await service.enroll(req('cal')));
show('enroll dee (full)', await service.enroll(req('dee')));
show('enroll eve (full)', await service.enroll(req('eve')));
show('enroll cal again (duplicate)', await service.enroll(req('cal')));
state();

show('eve leaves waitlist', await service.leaveWaitlist(req('eve')));
learners.revokeCompletion('cal', 'CS101'); // cal is no longer eligible
show('drop ana (cal skipped)', await service.drop(req('ana')));
state();

show('drop ana again (duplicate)', await service.drop(req('ana')));
show('drop cal (not enrolled)', await service.drop(req('cal')));
show('drop ghost (unknown)', await service.drop(req('ghost')));
state();
