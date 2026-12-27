// Shared by tests: a tool host that does nothing.
import type { KestrelToolHost } from '@kestrel/agent-contract';

const refuse = async () => ({ text: 'not available in this test', isError: true });
export const NO_TOOLS: KestrelToolHost = {
  listProjects: async () => [], addProject: refuse, handoff: refuse, offerPRWorkflow: refuse, startReview: async () => ({ text: 'declined' }),
  moveToProject: refuse, mergePart: refuse, scopeOfWork: refuse, agentList: refuse, agentRead: refuse, agentLearn: refuse, agentPropose: refuse, verifyReport: refuse, stageReport: refuse, workflowList: refuse, workflowRead: refuse, workflowPropose: refuse, workflowStart: refuse, factoryList: refuse, factoryRead: refuse, factoryPropose: refuse, factoryDraft: refuse, foremanRoute: refuse, factoryRequest: refuse, delegate: refuse, spawn: refuse, sessionStatus: refuse, askSession: refuse, sendNote: refuse, completeSessions: refuse, completeWorkstream: refuse, waitFor: refuse, archiveSession: refuse, foldSession: refuse, stopSession: refuse, renameSession: refuse, restoreSession: refuse, compactSession: refuse, sessionCommands: refuse, takeBackMessages: refuse, showWidget: refuse, sendFile: refuse, nextStep: refuse, postReview: refuse, suggest: refuse, ticketRead: refuse, ticketUpdate: refuse, followupRead: refuse, followupCheck: refuse, followupArchive: refuse, followupPlan: refuse, followupCombine: refuse, followupChange: refuse, knowledgeSearch: refuse, knowledgeRead: refuse, knowledgePropose: refuse, setupList: refuse, setupRunStep: refuse, setupRunCommand: refuse,
  importedList: refuse, importedRead: refuse, importedFile: refuse, importedProposeProject: refuse,
  browserNavigate: refuse, browserRead: refuse, browserClick: refuse, browserType: refuse, browserScreenshot: refuse, browserConsole: refuse,
  simList: refuse, simBoot: refuse, simLaunch: refuse, simScreenshot: refuse, simTap: refuse, simSwipe: refuse, simPinch: refuse, simType: refuse, simKey: refuse, simButton: refuse, simOpenUrl: refuse, simAppearance: refuse,
};
