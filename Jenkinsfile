pipeline {
    agent any

    parameters {
        string(name: 'GIT_BRANCH', defaultValue: 'develop', description: 'Rama Git a auditar')
    }

    tools {
        nodejs 'Node-20'
    }

    options {
        timeout(time: 15, unit: 'MINUTES')
        ansiColor('xterm')
    }

    environment {
        CI = 'true'
    }

    stages {
        stage('Checkout') {
            steps {
                script {
                    currentBuild.displayName = "#${currentBuild.number} [Rama: ${params.GIT_BRANCH}]"
                }
                git branch: "${params.GIT_BRANCH}", url: 'https://github.com/Francisco-Javier-Gutierrez/jobnet-back.git'
            }
        }

        stage('Install Dependencies') {
            steps {
                script {
                    if (isUnix()) {
                        sh 'npm install --include=dev'
                    } else {
                        bat 'npm install --include=dev'
                    }
                }
            }
        }

        stage('Quality Gate (lint + typecheck + test + build)') {
            steps {
                script {
                    if (isUnix()) {
                        sh 'npm run check'
                    } else {
                        bat 'npm run check'
                    }
                }
            }
        }

        stage('Coverage') {
            steps {
                script {
                    if (isUnix()) {
                        sh 'npm run test:coverage'
                    } else {
                        bat 'npm run test:coverage'
                    }
                }
            }
        }
    }

    post {
        success {
            echo '========================================================================'
            echo "✅ PIPELINE SUCCESSFUL: Auditoría aprobada para rama '${params.GIT_BRANCH}'."
            echo '   Listo para promoción automática a producción (main).'
            echo '========================================================================'
        }
        failure {
            echo '========================================================================'
            echo "❌ PIPELINE FAILED: Error detectado en rama '${params.GIT_BRANCH}'."
            echo '   Se bloquea la promoción a producción (main).'
            echo '========================================================================'
        }
        always {
            cleanWs deleteDirs: true, notFailBuild: true
        }
    }
}
