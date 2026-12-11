# TechTracker

Institutional Pre-OJT duty-hour monitoring and computer laboratory equipment condition auditing for incoming fourth-year BSIT students at ACLC College of Mandaue.

## Language

**Student**:
An incoming fourth-year BSIT learner enrolled in a **Batch** who logs **Duty Shift**s, submits **Task**s, and performs assigned **Lab Inspection**s.
_Avoid_: Trainee, intern, user

**Technical Staff**:
An institutional staff member (`ADMIN`) assigned to manage specific **Batch**es and laboratory rooms within their **Technical Staff Scope**.
_Avoid_: Coordinator, teacher, supervisor

**Technical Head**:
The executive administrator (`SUPERADMIN`) with cross-batch oversight, **System Policy** control, **Ruling**s on **Escalation Case**s, and full direct and batch messaging access.
_Avoid_: System Owner, SuperAdmin, root

**Batch**:
A scheduled Pre-OJT cohort of **Student**s overseen by assigned **Technical Staff** with a shared shift schedule.
_Avoid_: Class, cohort, group

**Technical Staff Scope**:
The set of **Batch**es, **Student**s, **Evidence**, and laboratory rooms a **Technical Staff** member is permitted to view or act on.
_Avoid_: Tenant, permission boundary

**Duty Shift**:
A Time-In and Time-Out attendance record with photo **Evidence** and no geolocation, distinguishing pending time from **Accredited Hours**.
_Avoid_: Punch, session

**Irregular Duty Shift**:
A **Duty Shift** logged outside its **Batch** schedule, which **Technical Staff** must review individually.
_Avoid_: Off-schedule punch, anomaly

**Accredited Hours**:
Verified duty hours approved by **Technical Staff** toward the 100-hour Pre-OJT requirement, separate from raw logged time.
_Avoid_: Raw hours, logged hours

**Evidence**:
An uploaded image or PDF supporting a **Duty Shift**, **Task**, **Lab Inspection**, or message, stored with image metadata stripped.
_Avoid_: Attachment, upload, file

**Task**:
An assigned or student-logged technical work item that progresses through submission, **Technical Staff** review, and acceptance or return.
_Avoid_: Assignment, ticket

**Lab Inspection**:
A room-by-unit computer laboratory condition audit covering every unit in the room, recording functioning, maintenance, or repair status without repair ticketing.
_Avoid_: Audit ticket, work order

**Escalation Case**:
A pending **Duty Shift** that **Technical Staff** refers to the **Technical Head** for a final **Ruling** instead of deciding it themselves.
_Avoid_: Appeal, ticket, complaint

**Ruling**:
The **Technical Head**'s final decision on an **Escalation Case**: approve (credit the **Duty Shift**) or reject (no credit).
_Avoid_: Verdict, resolution

**System Alert**:
A notification to the **Technical Head** about a security-relevant event, such as an account lockout.
_Avoid_: Warning, incident

**System Policy**:
The singleton institutional rule set governing completion hours, credit rounding, self-tasks, and open lab inspections.
_Avoid_: Config, settings
