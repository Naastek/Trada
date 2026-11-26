export declare const RAW_TRADA_APP_MANIFEST: {
    readonly schemaVersion: 1;
    readonly apps: readonly [{
        readonly key: "passauth";
        readonly technicalKey: "passauth";
        readonly label: "PassAuth";
        readonly chineseName: "账号中心";
        readonly kind: "platform-host";
        readonly lifecycle: "active";
        readonly runtimeEnabled: true;
        readonly grantable: false;
        readonly localPort: 5176;
        readonly publicBasePath: "/trada/passauth/";
        readonly apiBasePath: "/trada/passauth/api";
        readonly frontend: {
            readonly workspace: "frontend/apps/platform";
            readonly packageName: "@trada/platform-web";
            readonly sourceRoots: readonly ["src", "static"];
        };
        readonly backend: {
            readonly workspace: "backend/apps/platform";
            readonly packageName: "@trada/platform-api";
            readonly sourceRoots: readonly ["server"];
        };
    }, {
        readonly key: "formdesk";
        readonly technicalKey: "formdesk";
        readonly label: "FormDesk";
        readonly chineseName: "制单";
        readonly kind: "business-app";
        readonly lifecycle: "active";
        readonly runtimeEnabled: true;
        readonly grantable: true;
        readonly localPort: 8791;
        readonly publicBasePath: "/trada/formdesk/";
        readonly apiBasePath: "/trada/formdesk/api";
        readonly frontend: {
            readonly workspace: "frontend/apps/formdesk";
            readonly packageName: "@trada/formdesk-web";
            readonly sourceRoots: readonly ["src", "shared"];
        };
        readonly backend: {
            readonly workspace: "backend/apps/formdesk";
            readonly packageName: "@trada/formdesk-api";
            readonly sourceRoots: readonly ["server", "shared"];
        };
    }, {
        readonly key: "stoka";
        readonly technicalKey: "stoka";
        readonly label: "Stoka";
        readonly chineseName: "计划";
        readonly kind: "business-app";
        readonly lifecycle: "active";
        readonly runtimeEnabled: true;
        readonly grantable: true;
        readonly localPort: 3000;
        readonly publicBasePath: "/trada/stoka/";
        readonly apiBasePath: "/trada/stoka/api";
        readonly frontend: {
            readonly workspace: "frontend/apps/stoka";
            readonly packageName: "@trada/stoka-web";
            readonly sourceRoots: readonly ["src"];
        };
        readonly backend: {
            readonly workspace: "backend/apps/stoka";
            readonly packageName: "@trada/stoka-api";
            readonly sourceRoots: readonly ["server"];
        };
    }, {
        readonly key: "seal";
        readonly technicalKey: "seal";
        readonly label: "Seal";
        readonly chineseName: "用印归档";
        readonly kind: "business-app";
        readonly lifecycle: "active";
        readonly runtimeEnabled: true;
        readonly grantable: true;
        readonly localPort: 8792;
        readonly publicBasePath: "/trada/seal/";
        readonly apiBasePath: "/trada/seal/api";
        readonly frontend: {
            readonly workspace: "frontend/apps/seal";
            readonly packageName: "@trada/seal-web";
            readonly sourceRoots: readonly ["src", "shared"];
        };
        readonly backend: {
            readonly workspace: "backend/apps/seal";
            readonly packageName: "@trada/seal-api";
            readonly sourceRoots: readonly ["server", "shared"];
        };
    }, {
        readonly key: "expenses";
        readonly technicalKey: "expenses";
        readonly label: "Expenses";
        readonly chineseName: "费用报销";
        readonly kind: "business-app";
        readonly lifecycle: "active";
        readonly runtimeEnabled: true;
        readonly grantable: true;
        readonly localPort: 8794;
        readonly publicBasePath: "/trada/expenses/";
        readonly apiBasePath: "/trada/expenses/api";
        readonly frontend: {
            readonly workspace: "frontend/apps/expenses";
            readonly packageName: "@trada/expenses-web";
            readonly sourceRoots: readonly ["src"];
        };
        readonly backend: {
            readonly workspace: "backend/apps/expenses";
            readonly packageName: "@trada/expenses-api";
            readonly sourceRoots: readonly ["server"];
        };
    }, {
        readonly key: "richer";
        readonly technicalKey: "richer";
        readonly label: "Richer";
        readonly chineseName: "管理会计";
        readonly kind: "business-app";
        readonly lifecycle: "active";
        readonly runtimeEnabled: true;
        readonly grantable: true;
        readonly localPort: 8795;
        readonly publicBasePath: "/trada/richer/";
        readonly apiBasePath: "/trada/richer/api";
        readonly frontend: {
            readonly workspace: "frontend/apps/richer";
            readonly packageName: "@trada/richer-web";
            readonly sourceRoots: readonly ["src"];
        };
        readonly backend: {
            readonly workspace: "backend/apps/richer";
            readonly packageName: "@trada/richer-api";
            readonly sourceRoots: readonly ["server"];
        };
    }, {
        readonly key: "calculator";
        readonly technicalKey: "calculator";
        readonly label: "Calculator";
        readonly chineseName: "盈利测算";
        readonly kind: "business-app";
        readonly lifecycle: "active";
        readonly runtimeEnabled: true;
        readonly grantable: true;
        readonly localPort: 8796;
        readonly publicBasePath: "/trada/calculator/";
        readonly apiBasePath: "/trada/calculator/api";
        readonly frontend: {
            readonly workspace: "frontend/apps/calculator";
            readonly packageName: "@trada/calculator-web";
            readonly sourceRoots: readonly ["src"];
        };
        readonly backend: {
            readonly workspace: "backend/apps/calculator";
            readonly packageName: "@trada/calculator-api";
            readonly sourceRoots: readonly ["server"];
        };
    }, {
        readonly key: "folio";
        readonly technicalKey: "folio";
        readonly label: "Folio";
        readonly chineseName: "资料中心";
        readonly kind: "business-app";
        readonly lifecycle: "active";
        readonly runtimeEnabled: true;
        readonly grantable: true;
        readonly localPort: 8797;
        readonly publicBasePath: "/trada/folio/";
        readonly apiBasePath: "/trada/folio/api";
        readonly frontend: {
            readonly workspace: "frontend/apps/folio";
            readonly packageName: "@trada/folio-web";
            readonly sourceRoots: readonly ["src"];
        };
        readonly backend: {
            readonly workspace: "backend/apps/folio";
            readonly packageName: "@trada/folio-api";
            readonly sourceRoots: readonly ["server"];
        };
    }, {
        readonly key: "buttercheck";
        readonly technicalKey: "buttercheck";
        readonly label: "Buttercheck";
        readonly chineseName: "为了黄油！";
        readonly kind: "business-app";
        readonly lifecycle: "active";
        readonly runtimeEnabled: true;
        readonly grantable: true;
        readonly localPort: 8798;
        readonly publicBasePath: "/trada/buttercheck/";
        readonly apiBasePath: "/trada/buttercheck/api";
        readonly frontend: {
            readonly workspace: "frontend/apps/buttercheck";
            readonly packageName: "@trada/buttercheck-web";
            readonly sourceRoots: readonly ["src"];
        };
        readonly backend: {
            readonly workspace: "backend/apps/buttercheck";
            readonly packageName: "@trada/buttercheck-api";
            readonly sourceRoots: readonly ["server"];
        };
    }, {
        readonly key: "label";
        readonly technicalKey: "label";
        readonly label: "Label";
        readonly chineseName: "样品标签";
        readonly kind: "business-app";
        readonly lifecycle: "active";
        readonly runtimeEnabled: true;
        readonly grantable: true;
        readonly localPort: 8799;
        readonly publicBasePath: "/trada/label/";
        readonly apiBasePath: "/trada/label/api";
        readonly frontend: {
            readonly workspace: "frontend/apps/label";
            readonly packageName: "@trada/label-web";
            readonly sourceRoots: readonly ["src"];
        };
        readonly backend: {
            readonly workspace: "backend/apps/label";
            readonly packageName: "@trada/label-api";
            readonly sourceRoots: readonly ["server"];
        };
    }, {
        readonly key: "pacta";
        readonly technicalKey: "pacta";
        readonly label: "Pacta";
        readonly chineseName: "合同履约";
        readonly kind: "business-app";
        readonly lifecycle: "active";
        readonly runtimeEnabled: false;
        readonly grantable: false;
        readonly localPort: 8800;
        readonly publicBasePath: "/trada/pacta/";
        readonly apiBasePath: "/trada/pacta/api";
        readonly frontend: {
            readonly workspace: "frontend/apps/pacta";
            readonly packageName: "@trada/pacta-web";
            readonly sourceRoots: readonly ["src"];
        };
        readonly backend: {
            readonly workspace: "backend/apps/pacta";
            readonly packageName: "@trada/pacta-api";
            readonly sourceRoots: readonly ["server"];
        };
    }];
};
