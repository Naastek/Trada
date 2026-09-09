export declare const PASSWORD_MIN_LENGTH = 12;
export type PasswordRequirementKey = 'length' | 'lowercase' | 'uppercase' | 'number';
export interface PasswordRequirementResult {
    key: PasswordRequirementKey;
    label: string;
    met: boolean;
}
export interface PasswordEvaluation {
    accepted: boolean;
    score: number;
    requirements: PasswordRequirementResult[];
}
export declare function evaluatePassword(password: string): PasswordEvaluation;
