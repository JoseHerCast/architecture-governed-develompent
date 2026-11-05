workspace "<System>" "C4 model of the system (Structurizr DSL). Keep in sync with docs/architecture." {
    model {
        user = person "User"
        system = softwareSystem "<System>" {
            api = container "API" "Entry point" "<technology>"
            core = container "Core" "Domain logic (ports and adapters)" "<technology>"
            db = container "Database" "" "<technology>" "Database"
        }
        user -> api "Uses"
        api -> core "Calls"
        core -> db "Reads/writes via repository port"
    }
    views {
        systemContext system { include * autolayout lr }
        container system { include * autolayout lr }
        theme default
    }
}
