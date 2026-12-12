// Composition root for the layered modules: builds repositories, services and
// controllers with constructor injection, and exposes route definitions and
// scheduler jobs. Later slices register their modules here.

import { AuditRepository, SecretBox, SystemClock, TransactionRunner } from '../core/runtime.js';
import { Scheduler } from '../core/scheduler.js';
import {AvailabilitySendGate} from './sales-intake/availability.js';
import {CustomerManagementService} from './customers/service.js';
import {CustomerManagementController} from './customers/controller.js';
import { IdempotencyRepository } from '../core/http.js';
import { AccessRepository } from './access/access-repository.js';
import { AccessService } from './access/access-service.js';
import { AccessController } from './access/access-controller.js';
import { Totp } from './mfa/totp.js';
import { MfaRepository } from './mfa/mfa-repository.js';
import { MfaService } from './mfa/mfa-service.js';
import { MfaController } from './mfa/mfa-controller.js';
import { F1_RULES, RuleRegistry } from './rules/rule-definitions.js';
import {BUSINESS_RULES} from './rules/business-rule-definitions.js';
import { RuleRepository } from './rules/rule-repository.js';
import { RuleService } from './rules/rule-service.js';
import { RuleController } from './rules/rule-controller.js';
import {DecisionController} from './decisions/controller.js';
import { QuotationPolicyFloorSource, marginFloorDefinition } from './rules/quotation-policy-source.js';
import { NotificationRepository, NotificationService } from './notifications/notification-service.js';
import { WorkRepository } from './work/work-repository.js';
import { WorkService } from './work/work-service.js';
import { WorkController } from './work/work-controller.js';
import { RecordSyncJob, RecordSyncRepository } from './work/record-sync.js';
import { AutomationController, AutomationRepository, AutomationService } from './automation/automation-service.js';
import { ExceptionRepository, ExceptionService } from './exceptions/exception-service.js';
import { ExceptionController } from './exceptions/exception-controller.js';
import { OutboundRepository, ContactEmailDirectory } from './outbound/outbound-repository.js';
import { OutboundService } from './outbound/outbound-service.js';
import {ReplyDraftService} from './outbound/reply-service.js';
import {ReplyStandardizer} from './outbound/reply-standardizer.js';
import {SmtpOutboundMailer} from './outbound/smtp-mailer.js';
import {DocumentMailSources} from './outbound/document-sources.js';
import {DocumentDraftService} from './outbound/document-drafts.js';
import { OutboundController } from './outbound/outbound-controller.js';
import { ApprovalGate, BankRecipientGate, ChecklistGate, ManualResponseGate, RegisteredEmailGate, VerifiedRecordGate, WorkflowSwitchGate } from './outbound/gates.js';
import { TaskRepository } from './tasks/task-repository.js';
import { TaskService } from './tasks/task-service.js';
import { TaskController } from './tasks/task-controller.js';
import { AuditController, AuditQueryRepository, AuditService } from './admin/audit-service.js';
import { UserAdminController, UserAdminRepository, UserAdminService } from './admin/user-admin-service.js';
import { ProfileController, ProfileRepository, ProfileService } from './admin/profile-service.js';
import { SetupController, SetupRepository, SetupService } from './admin/setup-service.js';
import {CustomerWizardController,CustomerWizardRepository,CustomerWizardService} from './admin/tally-customer-wizard.js';
import {ItemWizardController,ItemWizardRepository,ItemWizardService} from './admin/tally-item-wizard.js';
import { DashboardController, DashboardRepository, DashboardService } from './dashboard/dashboard.js';
import { BadgeRepository, BadgeService, PreferencesController, PreferencesRepository, PreferencesService } from './preferences/preferences.js';
import {OperationsRepository} from './operations/operations-repository.js';
import {OperationsService} from './operations/operations-service.js';
import {OperationsController} from './operations/operations-controller.js';
import {OPERATIONS_RULES} from './operations/operations-rules.js';
import {ContractsRepository,ContractsService,ContractsController} from './operations/contracts.js';

export function createModules({ db, config, clock = new SystemClock(), outboundMailer, logger = console }) {
  const transactions = new TransactionRunner(db);
  const audit = new AuditRepository(db);

  const access = new AccessService({ repository: new AccessRepository(db), transactions, audit, mfaEnabled: Boolean(config.mfaEnabled) });
  const registry = new RuleRegistry([...F1_RULES,...OPERATIONS_RULES,...BUSINESS_RULES]).register(marginFloorDefinition(new QuotationPolicyFloorSource({ db })));
  const rules = new RuleService({ registry, repository: new RuleRepository(db), transactions, audit, access });
  const decisions=rules.decisions;
  const automation = new AutomationService({ repository: new AutomationRepository(db), transactions, audit, access });
  const notifications = new NotificationService({ repository: new NotificationRepository(db) });
  const mfa = new MfaService({ repository: new MfaRepository(db), totp: new Totp(), secretBox: new SecretBox(config.appEncryptionKey), clock, transactions, audit, access, config });
  const work = new WorkService({ repository: new WorkRepository(db), rules, automation, notifications, transactions, audit, access, clock });
  const exceptions = new ExceptionService({ repository: new ExceptionRepository(db), transactions, audit, access });
  exceptions.registerHandler('BACKDATE', { onApproved: (actor, c) => work.applyBackdate(actor, c) });
  const tasks = new TaskService({ repository: new TaskRepository(db), work, rules, automation, notifications, transactions, audit, access, clock });
  const operations = new OperationsService({repository:new OperationsRepository(db),transactions,audit,access,work,rules,clock});
  const customerManagement=new CustomerManagementService({db,clock,controlsService:operations});
  const contracts = new ContractsService({db,repository:new ContractsRepository(db),transactions,audit,access,clock});
  const outboundRepository = new OutboundRepository(db);
  const gates = [new VerifiedRecordGate(), new RegisteredEmailGate(), new ManualResponseGate(), new WorkflowSwitchGate({ automation }), new ChecklistGate(), new ApprovalGate(),new AvailabilitySendGate(db)];
  const outbound = new OutboundService({ repository: outboundRepository, gates, emailDirectory: new ContactEmailDirectory(db), mailer: outboundMailer??new SmtpOutboundMailer(config), transactions, audit, access });
  const replies=new ReplyDraftService({db,outbound,transactions,audit,standardizer:new ReplyStandardizer(config)});
  outbound.replies=replies;
  outbound.documents=new DocumentDraftService({db,outbound,sources:new DocumentMailSources({db,operations,work}),standardizer:replies.standardizer,transactions,audit,notifications});
  gates.push(new BankRecipientGate({isBankAddress:address=>replies.excluded(address)}));
  gates.push({name:'SOURCE_REVIEW',check:({draft})=>replies.check(draft)});
  const auditQuery = new AuditService({ repository: new AuditQueryRepository(db), access });
  const userAdmin = new UserAdminService({ repository: new UserAdminRepository(db), access, work, tasks, transactions, audit });

  const controllers = [
    new ProfileController(new ProfileService({ repository: new ProfileRepository(db), transactions, audit })),
    new CustomerManagementController(customerManagement),
    new DecisionController({decisions}),
    new ItemWizardController({wizard:new ItemWizardService({repository:new ItemWizardRepository(db),access,transactions,audit})}),
    new CustomerWizardController({wizard:new CustomerWizardService({repository:new CustomerWizardRepository(db),access,transactions,audit})}),
    new SetupController({setup:new SetupService({repository:new SetupRepository(db),users:new UserAdminRepository(db),access,rules,clock})}),
    new OperationsController({operations,outbound}),
    new ContractsController({contracts}),
    new AccessController({ access }), new MfaController({ mfa }), new RuleController({ rules }), new WorkController({ work }),
    new AutomationController({ automation }), new ExceptionController({ exceptions }), new OutboundController({ outbound }),
    new TaskController({ tasks }), new AuditController({ auditQuery }), new UserAdminController({ userAdmin, notifications }),
    new PreferencesController({ preferences: new PreferencesService({ repository: new PreferencesRepository(db) }), badges: new BadgeService({ repository: new BadgeRepository(db), access }) }),
    new DashboardController({ dashboard: new DashboardService({ repository: new DashboardRepository(db), access }) })
  ];

  const scheduler = new Scheduler({ db, logger })
    .register({ name: 'sla_escalation', intervalMs: 60_000, run: () => work.escalateOverdue() })
    .register({ name: 'task_reminders', intervalMs: 60_000, run: () => tasks.sendReminders() })
    .register(new RecordSyncJob({ repository: new RecordSyncRepository(db), work }));

  let loading = null;
  return {
    services: { access, rules, decisions, automation, notifications, mfa, work, exceptions, tasks, outbound, replies, auditQuery, userAdmin, operations, contracts, customerManagement },
    transactions, audit, scheduler, clock,
    idempotency: new IdempotencyRepository(db),
    routeDefinitions: () => controllers.flatMap((c) => c.routes()),
    /** Loads the access matrix once and installs it as the permission provider. */
    async ready() {
      if (!loading) loading = access.load().then(() => access.install());
      return loading;
    }
  };
}
