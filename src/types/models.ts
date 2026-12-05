/**
 * Core data model types for the Forms Lab platform
 */

/**
 * DataCollectionSpec - Business domain model
 *
 * Describes what data to collect: fields, types, constraints, conditions,
 * sensitivity, help text. Semantic, not presentational. Portable across
 * delivery modes.
 */
export interface DataCollectionSpec {
  id: string
  title: string
  description: string
  groups: RequirementGroup[]
  version?: string
}

export interface RequirementGroup {
  id: string
  title: string
  description?: string
  requirements: DataRequirement[]
}

export interface DataRequirement {
  id: string
  fieldName: string
  label: string
  fieldType: FieldType
  required: boolean
  helpText?: string
  validation?: ValidationRule[]
  condition?: Condition
  sensitivity?: SensitivityLevel
}

export type FieldType =
  | 'text'
  | 'email'
  | 'phone'
  | 'url'
  | 'number'
  | 'currency'
  | 'date'
  | 'boolean'
  | 'choice'
  | 'longText'

export interface ValidationRule {
  type: 'pattern' | 'min' | 'max' | 'minLength' | 'maxLength'
  value: string | number
  message?: string
}

export interface Condition {
  field: string
  operator: 'equals' | 'notEquals' | 'contains'
  value: string | number | boolean
}

export type SensitivityLevel = 'low' | 'medium' | 'high' | 'pii'

/**
 * FormSpec - UX/delivery layer
 *
 * Describes how to present a DataCollectionSpec as a form experience:
 * page flow, section ordering, progressive disclosure, delivery mode per
 * section, layout hints, help text strategy.
 */
export interface FormSpec {
  id: string
  specId: string // References DataCollectionSpec
  title: string
  pages: FormPage[]
  createdAt: string
  updatedAt: string
}

export interface FormPage {
  id: string
  title: string
  description?: string
  groups: string[] // References RequirementGroup ids
  deliveryMode: DeliveryMode
}

export type DeliveryMode = 'static' | 'conversational' | 'hybrid'

/**
 * Submission - Immutable collected data
 *
 * Validated data collected against a specific DataCollectionSpec version
 * (identified by git SHA). Lives outside spec repo. Links back to exact
 * spec state at collection time.
 */
export interface Submission {
  id: string
  specId: string
  specVersion: string // git SHA
  data: Record<string, unknown>
  submittedAt: string
  status: SubmissionStatus
}

export type SubmissionStatus = 'draft' | 'submitted' | 'processed'

/**
 * FormProject - Directory in git containing specs and assets
 *
 * The unit of collaboration. Contains DataCollectionSpec, FormSpecs,
 * and associated assets (source PDF, policy docs, delivery config).
 */
export interface FormProject {
  id: string
  name: string
  description: string
  spec: DataCollectionSpec
  formSpecs: FormSpec[]
  createdAt: string
  updatedAt: string
}

/**
 * Persona - User persona for catalog
 *
 * Represents a stakeholder who interacts with the system.
 */
export interface Persona {
  id: string
  name: string
  role: string
  description: string
  needs: string[]
  content: string // Full markdown content
}

/**
 * Decision - Architectural decision record
 */
export interface Decision {
  slug: string
  group: string
  title: string
  status: string
  tags: string[]
  decided: string
  content: string
}

/**
 * ArchitectureDoc - System architecture documentation
 */
export interface ArchitectureDoc {
  slug: string
  title: string
  status: string
  tags: string[]
  content: string
}

/**
 * Story - User story synced from GitHub Issues
 */
export interface Story {
  slug: string
  issue: number
  title: string
  milestone: string
  labels: string[]
  state: string
  syncedAt: string
  content: string
}

/**
 * PDF Extraction types
 */
export interface ExtractionResult {
  spec: DataCollectionSpec
  formSpec: FormSpec
  confidence: FieldConfidence[]
  fieldMapping: Record<string, string>
}

export interface FieldConfidence {
  fieldId: string
  confidence: number // 0-1
  flags?: string[] // e.g., "ambiguous-type", "conditional-logic-unclear"
}

export interface ExtractionOptions {
  model?: string // Bedrock model ID, defaults to Sonnet
}

/**
 * Project status for async extraction tracking
 */
export type ProjectStatus = 'extracting' | 'ready' | 'error'

/**
 * ProjectIndex - Lightweight operational index for projects
 *
 * Tracks project identity and status. Specs, PDFs, and confidence
 * data live in git bare repos (FormProjectRepo).
 */
export interface ProjectIndex {
  id: string
  slug: string
  name: string
  forkedFrom: string | null
  /**
   * Slug of the policy corpus this project was created from, when
   * applicable. `null` for projects imported from a PDF (the
   * extraction path). A non-null value means this project uses the
   * RAG-authoring flow and retrieval queries should be keyed on this
   * slug. Resolves against `listCorpora()` / `getCorpusMetadata()`
   * in the RAG service.
   */
  corpusSlug: string | null
  status: ProjectStatus
  error: string | null
  createdBy: string
  createdAt: number
  updatedAt: number
}

export interface NewProjectIndex {
  name: string
  slug: string
  createdBy: string
  forkedFrom?: string
  /** See ProjectIndex.corpusSlug. Optional; absent means PDF-based project. */
  corpusSlug?: string | null
}

/**
 * UserProfile - Persisted GitHub user profile
 *
 * Cached locally on login to avoid repeated API calls
 * and to support user display across the platform.
 */
export interface UserProfile {
  login: string
  name: string
  avatarUrl: string
  createdAt: number
  updatedAt: number
  githubId: number | null
  company: string | null
  location: string | null
  blog: string | null
  bio: string | null
  /** Public profile email from GitHub (unverified by us). */
  publicEmail: string | null
  twitterUsername: string | null
  htmlUrl: string | null
  /** GitHub account creation time as GitHub reported it (ISO string). */
  githubCreatedAt: string | number | null
  /** All addresses from GitHub `/user/emails`, replaced at each sign-in. */
  emails: UserEmail[]
}

/** One GitHub email address with its flags. */
export interface UserEmail {
  email: string
  primary: boolean
  verified: boolean
  visibility: string | null
}
