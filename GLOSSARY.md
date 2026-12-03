# TechTracker

Institutional Pre-OJT duty-hour monitoring and computer laboratory equipment condition auditing for incoming fourth-year BSIT students at ACLC College of Mandaue.

## Language

**Student**:
An incoming fourth-year BSIT learner enrolled in a **Batch** who logs **Duty Shift**s, submits **Task**s, and performs assigned **Lab Inspection**s.
_Avoid_: Trainee, intern, user

**Coordinator**:
An institutional staff member assigned to manage specific **Batch**es and laboratory rooms within their **Coordinator Scope**.
_Avoid_: Admin, teacher, supervisor

**System Owner**:
The executive administrator with cross-batch oversight, **System Policy** control, escalation rulings, and full direct and batch messaging access.
_Avoid_: SuperAdmin, root

**Batch**:
A scheduled Pre-OJT cohort of **Student**s overseen by one **Coordinator** with a shared shift schedule.
_Avoid_: Class, cohort, group

**Coordinator Scope**:
The set of **Batch**es, **Student**s, **Evidence**, and laboratory rooms a **Coordinator** is permitted to view or act on.
_Avoid_: Tenant, permission boundary

**Duty Shift**:
A Time-In and Time-Out attendance record with photo **Evidence** and no geolocation, distinguishing pending time from **Accredited Hours**.
_Avoid_: Punch, session

**Accredited Hours**:
Verified duty hours approved by a **Coordinator** toward the 100-hour Pre-OJT requirement, separate from raw logged time.
_Avoid_: Raw hours, logged hours

**Evidence**:
An uploaded image or PDF supporting a **Duty Shift**, **Task**, **Lab Inspection**, or message, stored with image metadata stripped.
_Avoid_: Attachment, upload, file

**Task**:
An assigned or student-logged technical work item that progresses through submission, **Coordinator** review, and acceptance or return.
_Avoid_: Assignment, ticket

**Lab Inspection**:
A room-by-unit computer laboratory condition audit recording functioning, maintenance, or repair status without repair ticketing.
_Avoid_: Audit ticket, work order

**System Policy**:
The singleton institutional rule set governing completion hours, auto-approval rounding, self-tasks, and open lab inspections.
_Avoid_: Config, settings
